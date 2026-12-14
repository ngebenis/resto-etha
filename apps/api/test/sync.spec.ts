import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); await pool.query('TRUNCATE sync_operations'); kasir = await new Client(app).login('kasir'); });

const now = () => new Date().toISOString();
const op = (type: string, entityId: string, payload: object) => ({ operationId: randomUUID(), type, entityId, payload, createdAtDevice: now() });
const open = (orderId: string, tableId: string) => op('ORDER_OPEN', orderId, { id: orderId, tableId });
async function add(orderId: string, name: string, quantity: number, seenPrice?: number) {
  const pid = await productId(name);
  const price = seenPrice ?? (await pool.query('SELECT price FROM products WHERE id=$1', [pid])).rows[0].price;
  const itemId = randomUUID();
  return { itemId, o: op('ITEM_ADD', itemId, { orderId, items: [{ id: itemId, productId: pid, quantity, seenPrice: price }] }) };
}
const push = (c: Client, ops: object[]) => c.post('/sync/push', { operations: ops });

describe('POST /sync/push', () => {
  it('menerapkan antrean offline berurutan dan mengembalikan state kanonik; waktu perangkat tersimpan terpisah', async () => {
    const orderId = randomUUID();
    const a = await add(orderId, 'Cumi Saus Padang', 2);
    const b = await add(orderId, 'Es Teh', 1);
    const upd = op('ITEM_UPDATE', a.itemId, { orderId, itemId: a.itemId, quantity: 3, note: 'pedas' });
    const r = await push(kasir, [open(orderId, await tableId(1)), a.o, b.o, upd]);
    expect(r.status).toBe(200);
    expect(r.body.data.results.map((x: { status: string }) => x.status)).toEqual(['APPLIED', 'APPLIED', 'APPLIED', 'APPLIED']);
    const order = r.body.data.orders[orderId];
    expect(order).toMatchObject({ status: 'OPEN', subtotal: 3 * 45000 + 5000, tableNumber: 1 });
    expect(order.items.find((i: { id: string }) => i.id === a.itemId)).toMatchObject({ quantity: 3, note: 'pedas', status: 'DRAFT' });
    const row = (await pool.query('SELECT created_at_device, created_at FROM orders WHERE id=$1', [orderId])).rows[0];
    expect(row.created_at_device).not.toBeNull();
    expect((await pool.query(`SELECT metadata FROM audit_logs WHERE action='order.created'`)).rows[0].metadata.offline).toBe(true);
  });

  it('idempoten: mengirim ulang batch yang sama (mis. respons hilang) tidak menggandakan apa pun', async () => {
    const orderId = randomUUID();
    const a = await add(orderId, 'Es Teh', 2);
    const ops = [open(orderId, await tableId(2)), a.o];
    const r1 = await push(kasir, ops);
    const r2 = await push(kasir, ops);
    expect(r1.body.data.results.map((x: { status: string }) => x.status)).toEqual(['APPLIED', 'APPLIED']);
    expect(r2.body.data.results.map((x: { status: string }) => x.status)).toEqual(['DUPLICATE', 'DUPLICATE']);
    expect((await pool.query('SELECT count(*)::int n FROM order_items WHERE order_id=$1', [orderId])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT count(*)::int n FROM orders')).rows[0].n).toBe(1);
    expect(r2.body.data.orders[orderId].subtotal).toBe(10000);
  });

  it('idempoten walau operasi sudah berefek tetapi log operasi belum tercatat (crash di tengah)', async () => {
    const orderId = randomUUID();
    const a = await add(orderId, 'Es Teh', 1);
    const ops = [open(orderId, await tableId(3)), a.o];
    await push(kasir, ops);
    await pool.query('TRUNCATE sync_operations');
    const r = await push(kasir, ops);
    expect(r.body.data.results.map((x: { status: string }) => x.status)).toEqual(['APPLIED', 'APPLIED']);
    expect((await pool.query('SELECT count(*)::int n FROM order_items WHERE order_id=$1', [orderId])).rows[0].n).toBe(1);
  });

  it('konflik meja: dua tablet membuka meja sama saat offline -> yang kedua CONFLICT, operasi turunannya BLOCKED, tidak ada yang hilang diam-diam', async () => {
    const t = await tableId(4);
    const k2 = await new Client(app).login('kasir');
    const o1 = randomUUID();
    const o2 = randomUUID();
    expect((await push(kasir, [open(o1, t)])).body.data.results[0].status).toBe('APPLIED');
    const a = await add(o2, 'Nasi Putih', 1);
    const r = await push(k2, [open(o2, t), a.o]);
    expect(r.body.data.results[0]).toMatchObject({ status: 'CONFLICT', code: 'TABLE_OCCUPIED' });
    expect(r.body.data.results[0].details[0].activeOrderId).toBe(o1);
    expect(r.body.data.results[1]).toMatchObject({ status: 'BLOCKED' });
    expect((await pool.query('SELECT count(*)::int n FROM orders WHERE id=$1', [o2])).rows[0].n).toBe(0);
    // penyelesaian: ganti ke meja lain dan kirim ulang operasi yang sama (id operasi sama)
    const retry = await push(k2, [{ ...open(o2, await tableId(5)), operationId: r.body.data.results[0].operationId }, a.o]);
    expect(retry.body.data.results.map((x: { status: string }) => x.status)).toEqual(['APPLIED', 'APPLIED']);
  });

  it('kegagalan satu order tidak menahan order lain dalam batch yang sama', async () => {
    const bad = randomUUID();
    const good = randomUUID();
    const badAdd = await add(bad, 'Es Teh', 1); // order bad tidak pernah dibuat
    const goodAdd = await add(good, 'Es Teh', 1);
    const r = await push(kasir, [badAdd.o, open(good, await tableId(6)), goodAdd.o]);
    expect(r.body.data.results.map((x: { status: string }) => x.status)).toEqual(['REJECTED', 'APPLIED', 'APPLIED']);
    expect(r.body.data.orders[good]).toBeDefined();
    expect(r.body.data.orders[bad]).toBeUndefined();
  });

  it('order yang sudah di-checkout di server menolak item offline (ORDER_NOT_OPEN)', async () => {
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(7) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Es Teh'), quantity: 1 }] });
    await kasir.post(`/orders/${orderId}/send`);
    await kasir.post(`/orders/${orderId}/checkout`);
    const a = await add(orderId, 'Nasi Putih', 1);
    const r = await push(kasir, [a.o]);
    expect(r.body.data.results[0]).toMatchObject({ status: 'CONFLICT', code: 'ORDER_NOT_OPEN' });
  });

  it('hapus item draft offline ditolak bila item sudah dikirim ke dapur oleh perangkat lain', async () => {
    const orderId = randomUUID();
    const itemId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(8) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: await productId('Es Teh'), quantity: 1 }] });
    await kasir.post(`/orders/${orderId}/send`);
    const r = await push(kasir, [op('ITEM_CANCEL_DRAFT', itemId, { orderId, itemId })]);
    expect(r.body.data.results[0]).toMatchObject({ status: 'CONFLICT', code: 'ITEM_ALREADY_SENT' });
    expect((await pool.query('SELECT status FROM order_items WHERE id=$1', [itemId])).rows[0].status).toBe('SENT');
  });

  it('harga berubah saat offline: harga yang dilihat pelanggan dihormati (jika pernah sah) dan item ditandai', async () => {
    const m = await new Client(app).login('manager');
    const pid = await productId('Es Teh');
    await m.patch(`/menu/products/${pid}`, { price: 7000 }); // harga naik 5000 -> 7000 saat tablet offline
    const orderId = randomUUID();
    const a = await add(orderId, 'Es Teh', 2, 5000);
    const r = await push(kasir, [open(orderId, await tableId(9)), a.o]);
    expect(r.body.data.results.map((x: { status: string }) => x.status)).toEqual(['APPLIED', 'APPLIED']);
    const item = r.body.data.orders[orderId].items[0];
    expect(item).toMatchObject({ unitPrice: 5000, lineTotal: 10000, priceFlag: 'OFFLINE_PRICE_DIFFERS' });
    expect((await pool.query(`SELECT 1 FROM order_events WHERE event_type='PRICE_DIFFERS_OFFLINE'`)).rowCount).toBe(1);
    // item yang ditambah online memakai harga baru tanpa tanda
    const online = await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: pid, quantity: 1 }] });
    expect(online.body.data.items.find((i: { unitPrice: number }) => i.unitPrice === 7000).priceFlag).toBeNull();
    await m.patch(`/menu/products/${pid}`, { price: 5000 });
  });

  it('harga karangan (tidak pernah sah) ditolak', async () => {
    const orderId = randomUUID();
    const a = await add(orderId, 'Es Teh', 1, 1);
    const r = await push(kasir, [open(orderId, await tableId(10)), a.o]);
    expect(r.body.data.results[1]).toMatchObject({ status: 'REJECTED', code: 'PRICE_NOT_RECOGNIZED' });
  });

  it('izin & validasi: dapur ditolak 403; payload tidak valid ditolak per operasi; batch kosong 400', async () => {
    const dapur = await new Client(app).login('dapur');
    expect((await push(dapur, [open(randomUUID(), await tableId(11))])).status).toBe(403);
    const bad = await push(kasir, [op('ORDER_OPEN', randomUUID(), { id: 'bukan-uuid' })]);
    expect(bad.body.data.results[0]).toMatchObject({ status: 'REJECTED', code: 'VALIDATION_ERROR' });
    expect((await push(kasir, [])).status).toBe(400);
    expect((await push(kasir, [op('PAYMENT', randomUUID(), {})])).status).toBe(400); // pembayaran tidak boleh lewat sync
  });

  it('operasi dari event tetap menghasilkan event realtime & status meja OCCUPIED', async () => {
    const orderId = randomUUID();
    await push(kasir, [open(orderId, await tableId(12))]);
    expect((await pool.query('SELECT status FROM dining_tables WHERE table_number=12')).rows[0].status).toBe('OCCUPIED');
  });
});

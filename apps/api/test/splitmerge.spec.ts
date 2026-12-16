import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client;
let dapur: Client;
let manager: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  await pool.query(`UPDATE orders SET status='CANCELLED' WHERE false`);
  kasir = await new Client(app).login('kasir');
  dapur = await new Client(app).login('dapur');
  manager = await new Client(app).login('manager');
});

const tbl = async (n: number) => (await pool.query<{ status: string }>('SELECT status FROM dining_tables WHERE table_number=$1', [n])).rows[0].status;
/** Order di meja n: Cumi x2 (90.000), Nasi x3 (15.000), Es Teh x2 (10.000) = 115.000 */
async function mk(n: number, lines: [string, number][] = [['Cumi Saus Padang', 2], ['Nasi Putih', 3], ['Es Teh', 2]]) {
  const id = randomUUID();
  await kasir.post('/orders', { id, tableId: await tableId(n) });
  const items = [] as { id: string; productId: string; quantity: number }[];
  for (const [name, q] of lines) items.push({ id: randomUUID(), productId: await productId(name), quantity: q });
  const r = await kasir.post(`/orders/${id}/items`, { items });
  expect(r.status).toBe(200);
  return { id, items };
}
const sub = async (id: string) => Number((await kasir.get(`/orders/${id}`)).body.data.subtotal);

describe('split bill per item', () => {
  it('memindah item ke tagihan baru di meja yang sama; total terjaga; meja tetap terisi; satu baris per meja di denah', async () => {
    const o = await mk(5);
    const nid = randomUUID();
    const r = await kasir.post(`/orders/${o.id}/split`, { newOrderId: nid, itemIds: [o.items[1].id, o.items[2].id] });
    expect(r.status).toBe(200);
    expect(r.body.data.source.subtotal).toBe(90000);
    expect(r.body.data.created).toMatchObject({ id: nid, status: 'OPEN', subtotal: 25000, tableNumber: 5 });
    expect(r.body.data.created.items.map((i: { name: string }) => i.name).sort()).toEqual(['Es Teh', 'Nasi Putih']);
    expect((await sub(o.id)) + (await sub(nid))).toBe(115000);
    expect(await tbl(5)).toBe('OCCUPIED');
    const tables = (await kasir.get('/tables')).body.data as { tableNumber: number; activeOrderCount: number; activeOrderTotal: number; activeOrderId: string }[];
    expect(tables.filter((t) => t.tableNumber === 5)).toHaveLength(1);
    expect(tables.find((t) => t.tableNumber === 5)).toMatchObject({ activeOrderCount: 2, activeOrderTotal: 115000, activeOrderId: o.id });
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='order.split'`)).rows[0].n).toBe(1);
    // kirim ulang dengan ID sama: tidak membuat order lagi
    const again = await kasir.post(`/orders/${o.id}/split`, { newOrderId: nid, itemIds: [o.items[1].id, o.items[2].id] });
    expect(again.status).toBe(200); expect(again.body.data.replay).toBe(true);
    expect((await pool.query(`SELECT count(*)::int n FROM orders WHERE split_from_order_id=$1`, [o.id])).rows[0].n).toBe(1);
    // ID sudah dipakai order lain
    const other = await mk(6);
    expect((await kasir.post(`/orders/${other.id}/split`, { newOrderId: nid, itemIds: [other.items[0].id] })).body.error.code).toBe('ID_CONFLICT');
  });

  it('validasi: izin, item asing, semua item, item batal, diskon, bukan OPEN', async () => {
    const o = await mk(5); const p = await mk(6);
    const body = (ids: string[]) => ({ newOrderId: randomUUID(), itemIds: ids });
    expect((await dapur.post(`/orders/${o.id}/split`, body([o.items[0].id]))).status).toBe(403);
    expect((await kasir.post(`/orders/${o.id}/split`, body([p.items[0].id]))).body.error.code).toBe('ITEM_NOT_IN_ORDER');
    expect((await kasir.post(`/orders/${o.id}/split`, body(o.items.map((i) => i.id)))).body.error.code).toBe('SPLIT_ALL_ITEMS');
    expect((await kasir.post(`/orders/${o.id}/split`, body([]))).status).toBe(400);
    await kasir.post(`/orders/${o.id}/items/${o.items[2].id}/cancel`, { reason: 'salah pesan' });
    expect((await kasir.post(`/orders/${o.id}/split`, body([o.items[2].id]))).body.error.code).toBe('ITEM_CANCELLED');
    expect((await manager.patch(`/orders/${p.id}`, { discount: 5000, discountReason: 'promo' })).status).toBe(200);
    expect((await kasir.post(`/orders/${p.id}/split`, body([p.items[0].id]))).body.error.code).toBe('ORDER_HAS_DISCOUNT');
    await kasir.post(`/orders/${o.id}/send`);
    await kasir.post(`/orders/${o.id}/checkout`);
    expect((await kasir.post(`/orders/${o.id}/split`, body([o.items[0].id]))).body.error.code).toBe('ORDER_NOT_OPEN');
  });

  it('bayar masing-masing tagihan; meja kosong hanya setelah SEMUA tagihan selesai; pindah meja & batal ikut aturan', async () => {
    const o = await mk(5);
    const nid = randomUUID();
    await kasir.post(`/orders/${o.id}/split`, { newOrderId: nid, itemIds: [o.items[1].id, o.items[2].id] });
    expect((await kasir.post(`/orders/${o.id}/move-table`, { toTableId: await tableId(9) })).body.error.code).toBe('SPLIT_GROUP_MOVE');
    await kasir.post('/cash-sessions/open', { openingCash: 100000 });
    await kasir.post(`/orders/${nid}/send`); await kasir.post(`/orders/${o.id}/send`);
    await kasir.post(`/orders/${nid}/checkout`);
    expect(await tbl(5)).toBe('OCCUPIED'); // tagihan lain masih OPEN
    const p1 = await kasir.post('/payments', { id: randomUUID(), orderId: nid, method: 'CASH', tenderedAmount: 30000 });
    expect(p1.status).toBe(200);
    expect(p1.body.data.payment ?? p1.body.data).toBeTruthy();
    expect(await tbl(5)).toBe('OCCUPIED'); // belum kosong
    await kasir.post(`/orders/${o.id}/checkout`);
    expect(await tbl(5)).toBe('WAITING_PAYMENT');
    const p2 = await kasir.post('/payments', { id: randomUUID(), orderId: o.id, method: 'CASH', tenderedAmount: 90000 });
    expect(p2.status).toBe(200);
    expect(await tbl(5)).toBe('EMPTY');
    // kas laci = jumlah kedua pembayaran
    const sold = (await pool.query(`SELECT sum(amount)::int s FROM payments WHERE status='VERIFIED'`)).rows[0].s;
    expect(sold).toBe(115000);
  });

  it('membatalkan tagihan hasil split tidak mengosongkan meja selama tagihan lain aktif', async () => {
    const o = await mk(5);
    const nid = randomUUID();
    await kasir.post(`/orders/${o.id}/split`, { newOrderId: nid, itemIds: [o.items[2].id] });
    expect((await manager.post(`/orders/${nid}/cancel`, { reason: 'salah' })).status).toBe(200);
    expect(await tbl(5)).toBe('OCCUPIED');
    // meja dengan tagihan induk aktif tetap tidak bisa dibuka order baru
    expect((await kasir.post('/orders', { id: randomUUID(), tableId: await tableId(5) })).body.error.code).toBe('TABLE_OCCUPIED');
  });
});

describe('merge bill', () => {
  it('menggabung order sumber ke tujuan: item pindah, total terjaga, sumber MERGED (bukan penjualan/pembatalan), meja sumber kosong', async () => {
    const a = await mk(6, [['Nasi Putih', 2]]);
    const b = await mk(7, [['Es Teh', 3]]);
    const r = await kasir.post(`/orders/${a.id}/merge`, { sourceOrderId: b.id });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: a.id, subtotal: 25000, status: 'OPEN' });
    expect(r.body.data.items).toHaveLength(2);
    const src = (await kasir.get(`/orders/${b.id}`)).body.data;
    expect(src).toMatchObject({ status: 'MERGED', subtotal: 0, total: 0 });
    expect(await tbl(7)).toBe('EMPTY'); expect(await tbl(6)).toBe('OCCUPIED');
    expect((await kasir.get('/orders')).body.data.map((o: { id: string }) => o.id)).not.toContain(b.id);
    // idempoten & tidak bisa digabung ke order lain
    expect((await kasir.post(`/orders/${a.id}/merge`, { sourceOrderId: b.id })).status).toBe(200);
    const c = await mk(8);
    expect((await kasir.post(`/orders/${c.id}/merge`, { sourceOrderId: b.id })).body.error.code).toBe('ALREADY_MERGED');
    expect((await pool.query(`SELECT count(*)::int n FROM order_items WHERE order_id=$1`, [a.id])).rows[0].n).toBe(2);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='order.merged'`)).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM orders WHERE status='CANCELLED'`)).rows[0].n).toBe(0);
  });

  it('validasi: diri sendiri, izin, diskon, bukan OPEN; split lalu gabung kembali di meja yang sama', async () => {
    const a = await mk(6); const b = await mk(7);
    expect((await kasir.post(`/orders/${a.id}/merge`, { sourceOrderId: a.id })).status).toBe(400);
    expect((await dapur.post(`/orders/${a.id}/merge`, { sourceOrderId: b.id })).status).toBe(403);
    await manager.patch(`/orders/${b.id}`, { discount: 1000, discountReason: 'promo' });
    expect((await kasir.post(`/orders/${a.id}/merge`, { sourceOrderId: b.id })).body.error.code).toBe('ORDER_HAS_DISCOUNT');
    await kasir.post(`/orders/${a.id}/send`); await kasir.post(`/orders/${a.id}/checkout`);
    expect((await kasir.post(`/orders/${a.id}/merge`, { sourceOrderId: b.id })).body.error.code).toBe('ORDER_NOT_OPEN');
    // split lalu gabung kembali
    const o = await mk(10);
    const nid = randomUUID();
    await kasir.post(`/orders/${o.id}/split`, { newOrderId: nid, itemIds: [o.items[0].id] });
    const m = await kasir.post(`/orders/${o.id}/merge`, { sourceOrderId: nid });
    expect(m.body.data.subtotal).toBe(115000);
    expect(await tbl(10)).toBe('OCCUPIED');
  });
});

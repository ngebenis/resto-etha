import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client;
let dapur: Client;
let manager: Client;
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  kasir = await new Client(app).login('kasir');
  dapur = await new Client(app).login('dapur');
  manager = await new Client(app).login('manager');
});

const item = async (name: string, quantity = 1, extra: object = {}) => ({ id: randomUUID(), productId: await productId(name), quantity, ...extra });

async function openWithItems(table: number) {
  const orderId = randomUUID();
  const t = await tableId(table);
  const r = await kasir.post('/orders', { id: orderId, tableId: t });
  expect(r.status).toBe(200);
  const add = await kasir.post(`/orders/${orderId}/items`, { items: [await item('Cumi Saus Padang', 2), await item('Nasi Putih', 3, { note: 'tanpa sambal' }), await item('Es Teh', 2)] });
  expect(add.status).toBe(200);
  return { orderId, t, add };
}

describe('alur POS lengkap (tunai)', () => {
  it('meja kosong -> order -> kirim dapur -> KDS -> item tambahan (delta) -> bayar tunai -> meja kosong', async () => {
    const { orderId, t, add } = await openWithItems(1);
    expect(add.body.data.subtotal).toBe(2 * 45000 + 3 * 5000 + 2 * 5000); // 115000
    expect((await pool.query('SELECT status FROM dining_tables WHERE id=$1', [t])).rows[0].status).toBe('OCCUPIED');

    const sent = await kasir.post(`/orders/${orderId}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.data.items.every((i: { status: string }) => i.status === 'SENT')).toBe(true);

    // KDS menerima tiket awal
    // Satu order campuran -> satu tiket per stasiun (makanan: Dapur Utama, Es Teh: Dapur Minuman)
    expect((await dapur.get('/kitchen/tickets')).body.data).toHaveLength(2);
    const utama = (await pool.query<{ id: string }>(`SELECT id FROM kitchen_stations WHERE name='Dapur Utama'`)).rows[0].id;
    const byUtama = async () => (await dapur.get(`/kitchen/tickets?stationId=${utama}`)).body.data;
    let tickets = await byUtama();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ tableNumber: 1, batchNo: 1, additional: false });
    expect(tickets[0].items).toHaveLength(2);

    // Dapur mengubah status: NEW -> PREPARING -> READY -> SERVED
    const kid = tickets[0].items[0].id;
    expect((await dapur.patch(`/kitchen/items/${kid}/status`, { status: 'PREPARING' })).status).toBe(200);
    expect((await dapur.patch(`/kitchen/items/${kid}/status`, { status: 'SERVED' })).status).toBe(409); // loncat status ditolak
    expect((await dapur.patch(`/kitchen/items/${kid}/status`, { status: 'READY' })).status).toBe(200);
    expect((await dapur.patch(`/kitchen/items/${kid}/status`, { status: 'SERVED' })).status).toBe(200);

    // Kasir menambah item -> tiket tambahan (delta) batch 2
    await kasir.post(`/orders/${orderId}/items`, { items: [await item('Udang Rebus', 1)] });
    await kasir.post(`/orders/${orderId}/send`);
    tickets = await byUtama();
    expect(tickets.map((x: { batchNo: number }) => x.batchNo)).toEqual([1, 2]); // FIFO
    expect(tickets[1]).toMatchObject({ additional: true });
    expect(tickets[1].items).toHaveLength(1);

    // Checkout
    const co = await kasir.post(`/orders/${orderId}/checkout`);
    expect(co.status).toBe(200);
    expect(co.body.data.status).toBe('WAITING_PAYMENT');
    expect(co.body.data.total).toBe(170000);
    expect((await pool.query('SELECT status FROM dining_tables WHERE id=$1', [t])).rows[0].status).toBe('WAITING_PAYMENT');
    // Order menunggu pembayaran tidak bisa diubah
    expect((await kasir.post(`/orders/${orderId}/items`, { items: [await item('Es Teh')] })).status).toBe(409);

    // Bayar tunai tanpa shift ditolak
    const payId = randomUUID();
    const noShift = await kasir.post('/payments', { id: payId, orderId, method: 'CASH', tenderedAmount: 200000 });
    expect(noShift.status).toBe(409);
    expect(noShift.body.error.code).toBe('NO_OPEN_SESSION');

    const sess = await kasir.post('/cash-sessions/open', { openingCash: 100000 });
    expect(sess.status).toBe(200);

    // Uang kurang ditolak
    expect((await kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: 100000 })).body.error.code).toBe('INSUFFICIENT_PAYMENT');

    const paid = await kasir.post('/payments', { id: payId, orderId, method: 'CASH', tenderedAmount: 200000 });
    expect(paid.status).toBe(200);
    expect(paid.body.data).toMatchObject({ status: 'VERIFIED', amount: 170000, tenderedAmount: 200000, changeAmount: 30000 });

    // Retry pembayaran dengan id sama: idempotent (tidak ada pembayaran ganda)
    const retry = await kasir.post('/payments', { id: payId, orderId, method: 'CASH', tenderedAmount: 200000 });
    expect(retry.status).toBe(200);
    expect((await pool.query('SELECT count(*)::int AS n FROM payments WHERE order_id=$1', [orderId])).rows[0].n).toBe(1);
    // Pembayaran kedua dengan id lain pada order lunas ditolak
    expect((await kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: 200000 })).status).toBe(409);

    const final = (await kasir.get(`/orders/${orderId}`)).body.data;
    expect(final.status).toBe('PAID');
    expect((await pool.query('SELECT status FROM dining_tables WHERE id=$1', [t])).rows[0].status).toBe('EMPTY');

    // Tutup shift: expected = 100000 + 170000
    const cur = (await kasir.get('/cash-sessions/current')).body.data;
    expect(cur.expectedCash).toBe(270000);
    const bad = await kasir.post(`/cash-sessions/${cur.id}/close`, { countedCash: 260000 });
    expect(bad.body.error.code).toBe('DIFFERENCE_REASON_REQUIRED');
    const closed = await kasir.post(`/cash-sessions/${cur.id}/close`, { countedCash: 260000, reason: 'Uang receh kurang' });
    expect(closed.body.data).toMatchObject({ expectedCash: 270000, difference: -10000 });

    // Audit tercatat untuk aksi finansial
    const actions = (await pool.query('SELECT action FROM audit_logs')).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['order.created', 'order.sent_to_kitchen', 'payment.cash_received', 'cash_session.closed', 'kitchen.item_status']));
  });

  it('operasi dapat dikirim ulang: buka order & tambah item dengan ID sama tidak menggandakan', async () => {
    const orderId = randomUUID();
    const t = await tableId(2);
    await kasir.post('/orders', { id: orderId, tableId: t });
    await kasir.post('/orders', { id: orderId, tableId: t });
    expect((await pool.query('SELECT count(*)::int AS n FROM orders WHERE id=$1', [orderId])).rows[0].n).toBe(1);
    const it = await item('Es Teh', 2);
    await kasir.post(`/orders/${orderId}/items`, { items: [it] });
    const again = await kasir.post(`/orders/${orderId}/items`, { items: [it] });
    expect(again.body.data.items).toHaveLength(1);
    expect(again.body.data.subtotal).toBe(10000);
  });

  it('dua tablet membuka meja yang sama: order kedua ditolak dengan petunjuk order aktif', async () => {
    const t = await tableId(3);
    const k2 = await new Client(app).login('kasir');
    const a = randomUUID();
    await kasir.post('/orders', { id: a, tableId: t });
    const r = await k2.post('/orders', { id: randomUUID(), tableId: t });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('TABLE_OCCUPIED');
    expect(r.body.error.details[0].activeOrderId).toBe(a);
  });

  it('pembukaan meja bersamaan: hanya satu order aktif', async () => {
    const t = await tableId(4);
    const k2 = await new Client(app).login('kasir');
    const res = await Promise.all([kasir.post('/orders', { id: randomUUID(), tableId: t }), k2.post('/orders', { id: randomUUID(), tableId: t })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('aturan pembatalan, diskon, pindah meja', () => {
  it('item DRAFT bisa dihapus kasir; item terkirim butuh izin & alasan dan tetap tercatat di KDS sebagai CANCELLED', async () => {
    const { orderId, add } = await openWithItems(5);
    const draftId = add.body.data.items[0].id;
    expect((await kasir.post(`/orders/${orderId}/items/${draftId}/cancel`, { reason: 'salah pilih' })).status).toBe(200);
    await kasir.post(`/orders/${orderId}/send`);
    const sentItem = (await kasir.get(`/orders/${orderId}`)).body.data.items.find((i: { status: string }) => i.status === 'SENT');
    const denied = await kasir.post(`/orders/${orderId}/items/${sentItem.id}/cancel`, { reason: 'pelanggan batal' });
    expect(denied.status).toBe(403);
    const ok = await manager.post(`/orders/${orderId}/items/${sentItem.id}/cancel`, { reason: 'pelanggan batal' });
    expect(ok.status).toBe(200);
    const tickets = (await dapur.get('/kitchen/tickets')).body.data;
    const cancelled = tickets.flatMap((t: { items: { orderItemId: string }[] }) => t.items).find((i: { orderItemId: string }) => i.orderItemId === sentItem.id);
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'pelanggan batal' });
    // jejak tidak dihapus
    expect((await pool.query('SELECT count(*)::int n FROM order_items WHERE id=$1', [sentItem.id])).rows[0].n).toBe(1);
    // item dibatalkan tidak dihitung ke subtotal
    const o = (await kasir.get(`/orders/${orderId}`)).body.data;
    const live = o.items.filter((i: { status: string }) => i.status !== 'CANCELLED').reduce((s: number, i: { lineTotal: number }) => s + i.lineTotal, 0);
    expect(o.subtotal).toBe(live);
  });

  it('item terkirim tidak bisa diubah qty; diskon hanya dengan izin dan alasan', async () => {
    const { orderId } = await openWithItems(6);
    await kasir.post(`/orders/${orderId}/send`);
    const first = (await kasir.get(`/orders/${orderId}`)).body.data.items[0];
    expect((await kasir.patch(`/orders/${orderId}/items/${first.id}`, { quantity: 9 })).status).toBe(409);
    expect((await kasir.patch(`/orders/${orderId}`, { discount: 5000, discountReason: 'promo' })).status).toBe(403);
    expect((await manager.patch(`/orders/${orderId}`, { discount: 5000 })).body.error.code).toBe('DISCOUNT_REASON_REQUIRED');
    const ok = await manager.patch(`/orders/${orderId}`, { discount: 5000, discountReason: 'promo pelanggan' });
    expect(ok.body.data).toMatchObject({ discount: 5000, total: 110000 });
    expect((await manager.patch(`/orders/${orderId}`, { discount: 999999, discountReason: 'x y z' })).status).toBe(400);
  });

  it('pindah meja: meja lama kosong, baru terisi, riwayat tercatat; target terisi ditolak', async () => {
    const { orderId, t } = await openWithItems(7);
    const to = await tableId(8);
    const busy = await tableId(9);
    await kasir.post('/orders', { id: randomUUID(), tableId: busy });
    expect((await kasir.post(`/orders/${orderId}/move-table`, { toTableId: busy })).status).toBe(409);
    const r = await kasir.post(`/orders/${orderId}/move-table`, { toTableId: to });
    expect(r.status).toBe(200);
    expect(r.body.data.tableNumber).toBe(8);
    const st = async (id: string) => (await pool.query('SELECT status FROM dining_tables WHERE id=$1', [id])).rows[0].status;
    expect([await st(t), await st(to)]).toEqual(['EMPTY', 'OCCUPIED']);
    expect((await pool.query('SELECT count(*)::int n FROM order_table_history WHERE order_id=$1', [orderId])).rows[0].n).toBe(1);
  });

  it('checkout ditolak jika masih ada item belum dikirim; batal order mengosongkan meja', async () => {
    const { orderId, t } = await openWithItems(10);
    expect((await kasir.post(`/orders/${orderId}/checkout`)).body.error.code).toBe('UNSENT_ITEMS');
    expect((await kasir.post(`/orders/${orderId}/cancel`, { reason: 'tamu pergi' })).status).toBe(200);
    expect((await pool.query('SELECT status FROM dining_tables WHERE id=$1', [t])).rows[0].status).toBe('EMPTY');
  });

  it('produk tidak tersedia ditolak', async () => {
    await pool.query(`UPDATE products SET is_available=false WHERE name='Udang Rebus'`);
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(11) });
    const r = await kasir.post(`/orders/${orderId}/items`, { items: [await item('Udang Rebus')] });
    expect(r.body.error.code).toBe('PRODUCT_UNAVAILABLE');
  });
});

describe('pajak & service charge (snapshot)', () => {
  it('memakai aturan aktif; perubahan konfigurasi tidak mengubah order yang sudah dibayar', async () => {
    await pool.query(`UPDATE charge_rules SET is_active=true, rate_bps=500 WHERE code='SERVICE'`);
    await pool.query(`UPDATE charge_rules SET is_active=true, rate_bps=1000, basis='SUBTOTAL_PLUS_SERVICE' WHERE code='PB1'`);
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(12) });
    await kasir.post(`/orders/${orderId}/items`, { items: [await item('Udang Telur Asin', 1), await item('Es Teh', 8)] }); // 60000+40000
    await kasir.post(`/orders/${orderId}/send`);
    const co = (await kasir.post(`/orders/${orderId}/checkout`)).body.data;
    expect(co).toMatchObject({ subtotal: 100000, serviceAmount: 5000, taxAmount: 10500, total: 115500 });
    expect(co.charges.map((c: { code: string }) => c.code)).toEqual(['SERVICE', 'PB1']);
    await kasir.post('/cash-sessions/open', { openingCash: 0 });
    await kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: 120000 });
    await pool.query(`UPDATE charge_rules SET rate_bps=0, is_active=false`);
    const after = (await kasir.get(`/orders/${orderId}`)).body.data;
    expect(after).toMatchObject({ status: 'PAID', total: 115500, serviceAmount: 5000, taxAmount: 10500 });
    expect(after.charges).toHaveLength(2);
  });
});

describe('QRIS statis (verifikasi kasir)', () => {
  it('QRIS tidak lunas sebelum diverifikasi; verifikasi menutup order; penolakan membuat order tetap menunggu', async () => {
    const orderId = randomUUID();
    const t = await tableId(13);
    await kasir.post('/orders', { id: orderId, tableId: t });
    await kasir.post(`/orders/${orderId}/items`, { items: [await item('Cap Cay Seafood', 1)] });
    await kasir.post(`/orders/${orderId}/send`);
    await kasir.post(`/orders/${orderId}/checkout`);
    const pid = randomUUID();
    const p = await kasir.post('/payments', { id: pid, orderId, method: 'QRIS_STATIC' });
    expect(p.body.data.status).toBe('PENDING_VERIFICATION');
    expect((await kasir.get(`/orders/${orderId}`)).body.data.status).toBe('WAITING_PAYMENT');
    expect((await pool.query('SELECT status FROM dining_tables WHERE id=$1', [t])).rows[0].status).toBe('WAITING_PAYMENT');
    // tidak bisa reopen saat pending, tidak ada pending ganda
    expect((await kasir.post(`/orders/${orderId}/reopen`)).body.error.code).toBe('PAYMENT_PENDING');
    expect((await kasir.post('/payments', { id: randomUUID(), orderId, method: 'QRIS_STATIC' })).status).toBe(409);
    // referensi wajib
    expect((await kasir.post(`/payments/${pid}/verify`, {})).status).toBe(400);
    // tolak lalu coba lagi
    expect((await kasir.post(`/payments/${pid}/reject`, { reason: 'dana belum masuk' })).body.data.status).toBe('REJECTED');
    expect((await kasir.get(`/orders/${orderId}`)).body.data.status).toBe('WAITING_PAYMENT');
    const pid2 = randomUUID();
    await kasir.post('/payments', { id: pid2, orderId, method: 'QRIS_STATIC' });
    const v = await kasir.post(`/payments/${pid2}/verify`, { reference: 'QRIS-REF-12345' });
    expect(v.body.data).toMatchObject({ status: 'VERIFIED', reference: 'QRIS-REF-12345' });
    // verifikasi ulang idempotent
    expect((await kasir.post(`/payments/${pid2}/verify`, { reference: 'QRIS-REF-12345' })).status).toBe(200);
    expect((await kasir.get(`/orders/${orderId}`)).body.data.status).toBe('PAID');
    expect((await pool.query('SELECT status FROM dining_tables WHERE id=$1', [t])).rows[0].status).toBe('EMPTY');
    // QRIS tidak masuk saldo kas tunai
    await kasir.post('/cash-sessions/open', { openingCash: 50000 });
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(50000);
  });

  it('dapur tidak boleh memverifikasi pembayaran', async () => {
    expect((await dapur.post(`/payments/${randomUUID()}/verify`, { reference: 'abcdef' })).status).toBe(403);
  });
});

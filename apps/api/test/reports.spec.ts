import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client;
let mgr: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  kasir = await new Client(app).login('kasir');
  mgr = await new Client(app).login('manager');
});

type Line = [string, number];
async function paidOrder(table: number, lines: Line[], method: 'CASH' | 'QRIS_STATIC' = 'CASH') {
  const orderId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(table) });
  await kasir.post(`/orders/${orderId}/items`, { items: await Promise.all(lines.map(async ([n, q]) => ({ id: randomUUID(), productId: await productId(n), quantity: q }))) });
  await kasir.post(`/orders/${orderId}/send`);
  const total = (await kasir.post(`/orders/${orderId}/checkout`)).body.data.total as number;
  if (method === 'CASH') {
    if (!(await kasir.get('/cash-sessions/current')).body.data) await kasir.post('/cash-sessions/open', { openingCash: 100000 });
    await kasir.post('/payments', { id: randomUUID(), orderId, method, tenderedAmount: total });
  } else {
    const pid = randomUUID();
    await kasir.post('/payments', { id: pid, orderId, method });
    await kasir.post(`/payments/${pid}/verify`, { reference: 'REF-1' });
  }
  const order = (await kasir.get(`/orders/${orderId}`)).body.data;
  return { orderId, total, items: order.items as { id: string; name: string }[] };
}
const sum = (rows: Record<string, number>[], k: string) => rows.reduce((s, r) => s + Number(r[k]), 0);

describe('laporan', () => {
  it('izin: kasir ditolak, manager boleh; validasi rentang tanggal', async () => {
    for (const p of ['dashboard', 'sales', 'products', 'payments', 'cashiers', 'voids', 'expenses', 'shifts', 'purchasing', 'inventory']) {
      expect((await kasir.get(`/reports/${p}`)).status).toBe(403);
      expect((await mgr.get(`/reports/${p}`)).status).toBe(200);
    }
    expect((await mgr.get('/reports/sales?from=2026-13-40')).status).toBe(400);
    expect((await mgr.get('/reports/sales?from=abc')).status).toBe(400);
    expect((await mgr.get('/reports/sales?from=2026-02-01&to=2026-01-01')).status).toBe(400);
    expect((await mgr.get('/reports/sales?from=2020-01-01&to=2026-01-01')).body.error.code).toBe('RANGE_TOO_LARGE');
    expect((await mgr.get('/reports/products?by=xx')).status).toBe(400);
  });

  it('data kosong: semua angka nol', async () => {
    const r = (await mgr.get('/reports/sales')).body.data;
    expect(r.rows).toEqual([]);
    expect(r.totals).toMatchObject({ orders: 0, total: 0, net: 0, averageTicket: 0 });
    const d = (await mgr.get('/reports/dashboard')).body.data;
    expect(d.sales.orders).toBe(0);
  });

  it('penjualan, pembayaran, kasir, produk, refund & pengeluaran cocok dengan SQL independen pada tabel sumber', async () => {
    await mgr.put('/orders/../expenses/settings', {}).catch(() => undefined);
    const a = await paidOrder(1, [['Es Teh', 2], ['Nasi Putih', 1]]); // 15000 tunai
    await paidOrder(2, [['Nasi Putih', 3]], 'QRIS_STATIC'); // 15000 qris
    await paidOrder(3, [['Es Teh', 1]]); // 5000 tunai
    // refund 1 Es Teh dari order a (oleh manager yang membuka shift sendiri)
    await mgr.post('/cash-sessions/open', { openingCash: 50000 });
    const es = a.items.find((i) => i.name === 'Es Teh')!;
    const rf = await mgr.post(`/orders/${a.orderId}/refunds`, { id: randomUUID(), items: [{ orderItemId: es.id, quantity: 1 }], reason: 'salah menu' });
    expect(rf.status).toBe(200);
    // pengeluaran
    const catId = (await pool.query<{ id: string }>(`SELECT id FROM expense_categories WHERE name='BBM'`)).rows[0].id;
    await kasir.post('/expenses', { id: randomUUID(), categoryId: catId, description: 'Bensin', amount: 20000, source: 'CASH_DRAWER' });
    await kasir.post('/expenses', { id: randomUUID(), categoryId: catId, description: 'Bensin transfer', amount: 30000, source: 'OTHER' });

    // --- penjualan
    const s = (await mgr.get('/reports/sales')).body.data;
    const q = (await pool.query(`SELECT count(*)::int n, sum(subtotal) g, sum(total) t, sum(refunded_amount) r FROM orders WHERE status='PAID'`)).rows[0];
    expect(s.totals).toMatchObject({ orders: q.n, gross: Number(q.g), total: Number(q.t), refunds: Number(q.r), net: Number(q.t) - Number(q.r) });
    expect(s.totals).toMatchObject({ orders: 3, total: 35000, refunds: 5000, net: 30000, averageTicket: Math.round(35000 / 3) });
    expect(s.rows).toHaveLength(1);

    // --- dashboard hari ini = laporan penjualan hari ini
    const d = (await mgr.get('/reports/dashboard')).body.data;
    expect(d.sales).toEqual(s.totals);
    expect(d.expenses).toEqual({ total: 50000, count: 2 });
    expect(d.live.activeOrders).toBe(0);

    // --- pembayaran: tunai 20000 + qris 15000 = total order; refund tunai 5000
    const p = (await mgr.get('/reports/payments')).body.data;
    const cash = p.rows.find((x: { method: string }) => x.method === 'CASH');
    const qris = p.rows.find((x: { method: string }) => x.method === 'QRIS_STATIC');
    expect(cash).toMatchObject({ amount: 20000, refunds: 5000, net: 15000, count: 2 });
    expect(qris).toMatchObject({ amount: 15000, refunds: 0, count: 1 });
    expect(p.reconciliation).toEqual({ ordersTotal: 35000, paymentsTotal: 35000, difference: 0 });
    const pq = (await pool.query(`SELECT sum(amount) a FROM payments WHERE status='VERIFIED'`)).rows[0].a;
    expect(p.totals.amount).toBe(Number(pq));

    // --- kasir
    const c = (await mgr.get('/reports/cashiers')).body.data.rows;
    expect(sum(c, 'total')).toBe(35000);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ orders: 3, cash: 20000, qris: 15000 });

    // --- produk & kategori: total kotor = subtotal order; refund Es Teh 1 pcs
    const pr = (await mgr.get('/reports/products')).body.data;
    expect(pr.totals.gross).toBe(Number(q.g));
    const esRow = pr.rows.find((x: { name: string }) => x.name === 'Es Teh');
    expect(esRow).toMatchObject({ quantity: 3, gross: 15000, refundedQuantity: 1, refundedValue: 5000, net: 10000 });
    const ct = (await mgr.get('/reports/products?by=category')).body.data;
    expect(ct.totals).toEqual(pr.totals);

    // --- pengeluaran: hanya APPROVED
    const e = (await mgr.get('/reports/expenses')).body.data;
    expect(e.totals).toMatchObject({ amount: 50000, drawer: 20000, other: 30000, count: 2 });
    expect(e.rows).toEqual([{ group: 'PETTY_CASH', groupLabel: '2. Biaya kas kecil', category: 'BBM', count: 2, amount: 50000, drawer: 20000, other: 30000 }]);
    const eq = (await pool.query(`SELECT sum(amount) a FROM expenses WHERE status='APPROVED'`)).rows[0].a;
    expect(e.totals.amount).toBe(Number(eq));

    // --- refund di laporan void/refund
    const v = (await mgr.get('/reports/voids')).body.data;
    expect(v.totals).toMatchObject({ refunds: 1, refundAmount: 5000 });
  });

  it('refund dikaitkan ke tanggal penjualan asal pada laporan penjualan', async () => {
    const a = await paidOrder(1, [['Es Teh', 2]]);
    await pool.query(`UPDATE orders SET closed_at = closed_at - interval '3 days' WHERE id=$1`, [a.orderId]);
    await mgr.post('/cash-sessions/open', { openingCash: 50000 });
    const rf = await mgr.post(`/orders/${a.orderId}/refunds`, { id: randomUUID(), items: [{ orderItemId: a.items[0].id, quantity: 1 }], reason: 'salah menu' });
    expect(rf.status).toBe(200);
    const today = (await mgr.get('/reports/sales?from=' + new Date().toISOString().slice(0, 10))).body.data;
    expect(today.totals.orders).toBe(0);
    expect(today.totals.refunds).toBe(0);
    const all = (await mgr.get('/reports/sales?from=' + new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10))).body.data;
    expect(all.totals).toMatchObject({ orders: 1, total: 10000, refunds: 5000, net: 5000 });
    // laporan void/refund memakai tanggal refund dilakukan (hari ini)
    expect((await mgr.get('/reports/voids?from=' + new Date().toISOString().slice(0, 10))).body.data.totals.refunds).toBe(1);
  });

  it('batas hari memakai zona waktu toko (Asia/Jakarta), bukan UTC', async () => {
    const a = await paidOrder(1, [['Es Teh', 1]]);
    // 2026-03-10 17:30 UTC = 2026-03-11 00:30 WIB
    await pool.query(`UPDATE orders SET closed_at='2026-03-10T17:30:00Z' WHERE id=$1`, [a.orderId]);
    const r = (await mgr.get('/reports/sales?from=2026-03-10&to=2026-03-11')).body.data;
    expect(r.rows.map((x: { date: string }) => x.date)).toEqual(['2026-03-11']);
  });

  it('pembatalan order & item tampil di laporan batal; shift tertutup tampil dengan selisih', async () => {
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(5) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Es Teh'), quantity: 1 }] });
    const x = await kasir.post(`/orders/${orderId}/cancel`, { reason: 'pelanggan pergi' });
    expect(x.status).toBe(200);
    const v = (await mgr.get('/reports/voids')).body.data;
    expect(v.totals.cancelledOrders).toBe(1);
    expect(v.cancelledOrders[0].reason).toBe('pelanggan pergi');

    await paidOrder(1, [['Es Teh', 2]]);
    const sh = (await kasir.get('/cash-sessions/current')).body.data;
    const catId = (await pool.query<{ id: string }>(`SELECT id FROM expense_categories WHERE name='BBM'`)).rows[0].id;
    await kasir.post('/expenses', { id: randomUUID(), categoryId: catId, description: 'Bensin', amount: 20000, source: 'CASH_DRAWER' });
    await kasir.post(`/cash-sessions/${sh.id}/close`, { countedCash: 85000, reason: 'kurang uang receh' });
    const r = (await mgr.get('/reports/shifts')).body.data;
    expect(r.rows).toHaveLength(1);
    // 100000 awal + 10000 tunai - 20000 pengeluaran = 90000 harapan; hitung 85000 => -5000
    expect(r.rows[0]).toMatchObject({ opening: 100000, cashSales: 10000, cashRefunds: 0, cashExpenses: 20000, expected: 90000, counted: 85000, difference: -5000, differenceReason: 'kurang uang receh' });
    expect(r.openShifts).toBe(0);
  });

  it('laporan inventory & pembelian berjalan', async () => {
    const ing = (await mgr.post('/inventory/ingredients', { name: 'Udang', baseUnit: 'g', minStock: 500 })).body.data;
    await mgr.post('/inventory/opname', { id: randomUUID(), lines: [{ ingredientId: ing.id, countedQuantity: 100 }] });
    const inv = (await mgr.get('/reports/inventory')).body.data;
    expect(inv.stock[0]).toMatchObject({ name: 'Udang', quantity: 100, low: true });
    expect(inv.movements[0]).toMatchObject({ name: 'Udang', adjustments: 100 });
    expect((await mgr.get('/reports/dashboard')).body.data.live.lowStockItems).toBe(1);
  });
});

import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client;
let manager: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  kasir = await new Client(app).login('kasir');
  manager = await new Client(app).login('manager');
});

type Line = [string, number];
/** Buat order lunas. method CASH memakai shift kasir; QRIS diverifikasi kasir. */
async function paidOrder(table: number, lines: Line[], method: 'CASH' | 'QRIS_STATIC' = 'CASH') {
  const orderId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(table) });
  await kasir.post(`/orders/${orderId}/items`, { items: await Promise.all(lines.map(async ([n, q]) => ({ id: randomUUID(), productId: await productId(n), quantity: q }))) });
  await kasir.post(`/orders/${orderId}/send`);
  const total = (await kasir.post(`/orders/${orderId}/checkout`)).body.data.total as number;
  if (method === 'CASH') {
    if (!(await kasir.get('/cash-sessions/current')).body.data) await kasir.post('/cash-sessions/open', { openingCash: 0 });
    await kasir.post('/payments', { id: randomUUID(), orderId, method, tenderedAmount: total });
  } else {
    const pid = randomUUID();
    await kasir.post('/payments', { id: pid, orderId, method });
    await kasir.post(`/payments/${pid}/verify`, { reference: 'QRIS-REF-1' });
  }
  const order = (await kasir.get(`/orders/${orderId}`)).body.data;
  return { orderId, total, order, items: order.items as { id: string; name: string; quantity: number }[] };
}
const refundBody = (items: { orderItemId: string; quantity: number }[], extra: object = {}) => ({ id: randomUUID(), items, reason: 'Makanan tidak sesuai', ...extra });

describe('refund / koreksi order lunas', () => {
  it('hanya role dengan izin refund; kasir ditolak', async () => {
    const { orderId, items } = await paidOrder(1, [['Es Teh', 2]]);
    const r = await kasir.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: items[0].id, quantity: 1 }]));
    expect(r.status).toBe(403);
  });

  it('refund parsial tunai: nilai dihitung server, kas shift berkurang, order tetap PAID, audit tercatat', async () => {
    const { orderId, items } = await paidOrder(2, [['Es Teh', 2], ['Nasi Putih', 1]]); // 10000 + 5000
    await manager.post('/cash-sessions/open', { openingCash: 100000 });
    const es = items.find((i) => i.name === 'Es Teh')!;
    const body = refundBody([{ orderItemId: es.id, quantity: 1 }]);
    const r = await manager.post(`/orders/${orderId}/refunds`, body);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ method: 'CASH', amount: 5000 });
    const o = (await manager.get(`/orders/${orderId}`)).body.data;
    expect(o).toMatchObject({ status: 'PAID', total: 15000, refundedAmount: 5000 });
    expect(o.items.find((i: { name: string }) => i.name === 'Es Teh').refundedQty).toBe(1);
    expect(o.refunds).toHaveLength(1);
    // laci manager: 100000 awal - 5000 refund (penjualan tercatat di shift kasir, bukan manager)
    expect((await manager.get('/cash-sessions/current')).body.data).toMatchObject({ cashRefunds: 5000, expectedCash: 95000 });
    const a = (await pool.query(`SELECT metadata FROM audit_logs WHERE action='order.refunded'`)).rows;
    expect(a).toHaveLength(1);
    expect(a[0].metadata).toMatchObject({ amount: 5000, reason: 'Makanan tidak sesuai' });
    // kirim ulang dengan id sama: tidak dobel
    expect((await manager.post(`/orders/${orderId}/refunds`, body)).status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM refunds')).rows[0].n).toBe(1);
    expect((await manager.get(`/orders/${orderId}`)).body.data.refundedAmount).toBe(5000);
  });

  it('tidak bisa melebihi sisa qty; refund akhir menutup sisa total persis', async () => {
    await pool.query(`UPDATE charge_rules SET is_active=true, rate_bps=500 WHERE code='SERVICE'`);
    await pool.query(`UPDATE charge_rules SET is_active=true, rate_bps=1000, basis='SUBTOTAL_PLUS_SERVICE' WHERE code='PB1'`);
    const { orderId, total, items } = await paidOrder(3, [['Es Teh', 3]]); // subtotal 15000 -> total 17325
    expect(total).toBe(17325);
    await manager.post('/cash-sessions/open', { openingCash: 50000 });
    const id = items[0].id;
    const r1 = await manager.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: id, quantity: 1 }]));
    expect(r1.body.data.amount).toBe(5775); // 17325 / 3
    expect((await manager.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: id, quantity: 3 }]))).body.error.code).toBe('REFUND_EXCEEDS_QTY');
    const r2 = await manager.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: id, quantity: 2 }]));
    expect(r2.body.data.amount).toBe(17325 - 5775);
    const o = (await manager.get(`/orders/${orderId}`)).body.data;
    expect(o.refundedAmount).toBe(total); // tepat, tanpa selisih pembulatan
    expect((await manager.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: id, quantity: 1 }]))).body.error.code).toBe('REFUND_EXCEEDS_QTY');
  });

  it('refund tunai butuh shift terbuka dan saldo kas cukup', async () => {
    const { orderId, items } = await paidOrder(4, [['Udang Rebus', 1]]); // 55000
    const body = refundBody([{ orderItemId: items[0].id, quantity: 1 }]);
    expect((await manager.post(`/orders/${orderId}/refunds`, body)).body.error.code).toBe('NO_OPEN_SESSION');
    await manager.post('/cash-sessions/open', { openingCash: 10000 });
    expect((await manager.post(`/orders/${orderId}/refunds`, body)).body.error.code).toBe('INSUFFICIENT_CASH');
    expect((await pool.query('SELECT count(*)::int n FROM refunds')).rows[0].n).toBe(0);
  });

  it('refund QRIS wajib referensi bukti transfer dan tidak mengubah kas laci', async () => {
    const { orderId, items } = await paidOrder(5, [['Cap Cay Seafood', 1]], 'QRIS_STATIC'); // 40000
    const line = [{ orderItemId: items[0].id, quantity: 1 }];
    expect((await manager.post(`/orders/${orderId}/refunds`, refundBody(line))).body.error.code).toBe('REFERENCE_REQUIRED');
    const r = await manager.post(`/orders/${orderId}/refunds`, refundBody(line, { reference: 'TRF-REFUND-99' }));
    expect(r.body.data).toMatchObject({ method: 'QRIS_STATIC', amount: 40000, reference: 'TRF-REFUND-99' });
    await manager.post('/cash-sessions/open', { openingCash: 1000 });
    expect((await manager.get('/cash-sessions/current')).body.data.expectedCash).toBe(1000);
  });

  it('refund hanya untuk order yang sudah dibayar', async () => {
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(6) });
    const itemId = randomUUID();
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: await productId('Es Teh'), quantity: 1 }] });
    const r = await manager.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: itemId, quantity: 1 }]));
    expect(r.body.error.code).toBe('ORDER_NOT_PAID');
  });

  it('dua refund bersamaan untuk qty yang sama: hanya satu berhasil', async () => {
    const { orderId, items } = await paidOrder(7, [['Es Teh', 1]]);
    const m2 = await new Client(app).login('owner', 'owner123');
    await manager.post('/cash-sessions/open', { openingCash: 50000 });
    await m2.post('/cash-sessions/open', { openingCash: 50000 });
    const line = [{ orderItemId: items[0].id, quantity: 1 }];
    const res = await Promise.all([manager.post(`/orders/${orderId}/refunds`, refundBody(line)), m2.post(`/orders/${orderId}/refunds`, refundBody(line))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await pool.query('SELECT refunded_amount FROM orders WHERE id=$1', [orderId])).rows[0].refunded_amount).toBe(5000);
  });

  it('tutup shift memperhitungkan refund tunai', async () => {
    const { orderId, items } = await paidOrder(8, [['Es Teh', 2]]);
    await manager.post('/cash-sessions/open', { openingCash: 20000 });
    await manager.post(`/orders/${orderId}/refunds`, refundBody([{ orderItemId: items[0].id, quantity: 2 }]));
    const cur = (await manager.get('/cash-sessions/current')).body.data;
    expect(cur.expectedCash).toBe(10000);
    const closed = await manager.post(`/cash-sessions/${cur.id}/close`, { countedCash: 10000 });
    expect(closed.body.data).toMatchObject({ expectedCash: 10000, difference: 0 });
  });
});

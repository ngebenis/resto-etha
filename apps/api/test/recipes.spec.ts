import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let mgr: Client; let kasir: Client; let dapur: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); dapur = await new Client(app).login('dapur');
});

const bal = async (id: string) => (await pool.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [id])).rows[0]?.quantity ?? 0;
async function setup(stock = 5000, confirm = true) {
  const ing = (await mgr.post('/inventory/ingredients', { name: `Cumi ${randomUUID().slice(0, 4)}`, baseUnit: 'g' })).body.data;
  await mgr.post('/inventory/opname', { id: randomUUID(), note: 'saldo awal', lines: [{ ingredientId: ing.id, countedQuantity: stock }] });
  const pid = await productId('Cumi Saus Padang');
  const put = await mgr.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 200 }] });
  expect(put.status).toBe(200);
  if (confirm) expect((await mgr.post(`/recipes/${pid}/confirm`)).status).toBe(200);
  return { ing, pid };
}
async function order(tableNo: number, pid: string, qty: number) {
  const orderId = randomUUID(); const itemId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(tableNo) });
  await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: pid, quantity: qty }] });
  return { orderId, itemId };
}
const kitchenItem = async (itemId: string) => (await pool.query<{ id: string; status: string }>('SELECT id, status FROM kitchen_ticket_items WHERE order_item_id=$1', [itemId])).rows[0];
const setKitchen = async (itemId: string, status: string) => expect((await dapur.patch(`/kitchen/items/${(await kitchenItem(itemId)).id}/status`, { status })).status).toBe(200);

describe('resep & pemotongan stok', () => {
  it('izin: kasir tidak bisa mengubah resep; resep DRAFT tidak memotong stok; CONFIRMED memotong saat dikirim ke dapur', async () => {
    const { ing, pid } = await setup(5000, false);
    expect((await kasir.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 1 }] })).status).toBe(403);
    const o1 = await order(1, pid, 2);
    expect((await kasir.post(`/orders/${o1.orderId}/send`)).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000); // draft: tidak memotong
    await mgr.post(`/recipes/${pid}/confirm`);
    const o2 = await order(2, pid, 2);
    await kasir.post(`/orders/${o2.orderId}/items`, { items: [] }).catch(() => undefined);
    expect(await bal(ing.id)).toBe(5000); // belum dikirim
    expect((await kasir.post(`/orders/${o2.orderId}/send`)).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000 - 2 * 200);
    const mv = (await pool.query(`SELECT kind, quantity_delta, ref_id FROM stock_movements WHERE kind='SALE'`)).rows;
    expect(mv).toHaveLength(1);
    expect(mv[0]).toMatchObject({ quantity_delta: -400, ref_id: o2.itemId });
  });

  it('resep kosong tidak bisa dikonfirmasi; bahan ganda ditolak; satuan tanpa konversi ditolak', async () => {
    const ing = (await mgr.post('/inventory/ingredients', { name: 'Tes', baseUnit: 'g' })).body.data;
    const pid = await productId('Es Teh');
    expect((await mgr.post(`/recipes/${pid}/confirm`)).status).toBe(404);
    expect((await mgr.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 1 }, { ingredientId: ing.id, quantity: 2 }] })).body.error.code).toBe('DUPLICATE_INGREDIENT');
    expect((await mgr.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, unitCode: 'kg', quantity: 1 }] })).body.error.code).toBe('UNIT_NOT_CONVERTIBLE');
  });

  it('stok kurang tidak memblokir penjualan: terpotong sebatas saldo dan kekurangan tercatat', async () => {
    const { ing, pid } = await setup(300);
    const o = await order(3, pid, 2); // butuh 400, ada 300
    expect((await kasir.post(`/orders/${o.orderId}/send`)).status).toBe(200);
    expect(await bal(ing.id)).toBe(0);
    expect((await pool.query('SELECT required, deducted FROM item_consumptions WHERE order_item_id=$1', [o.itemId])).rows[0]).toMatchObject({ required: 400, deducted: 300 });
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='recipe.stock_shortfall'`)).rows[0].n).toBe(1);
  });

  it('batal sebelum matang (NEW/PREPARING) mengembalikan stok; batal seluruh order juga', async () => {
    const { ing, pid } = await setup();
    const a = await order(4, pid, 1);
    await kasir.post(`/orders/${a.orderId}/send`);
    expect(await bal(ing.id)).toBe(4800);
    await setKitchen(a.itemId, 'PREPARING');
    const sup = mgr;
    expect((await sup.post(`/orders/${a.orderId}/items/${a.itemId}/cancel`, { reason: 'Salah pesan' })).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000);
    const b = await order(5, pid, 2);
    await kasir.post(`/orders/${b.orderId}/send`);
    expect(await bal(ing.id)).toBe(4600);
    expect((await sup.post(`/orders/${b.orderId}/cancel`, { reason: 'Customer pergi' })).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000);
    expect((await pool.query(`SELECT count(*)::int n FROM ready_portions`)).rows[0].n).toBe(0);
  });
});

describe('porsi siap saji', () => {
  it('item matang (READY) yang dibatalkan jadi porsi; pesanan berikutnya memakainya tanpa memotong stok lagi', async () => {
    const { ing, pid } = await setup();
    const sup = mgr;
    const a = await order(6, pid, 1);
    await kasir.post(`/orders/${a.orderId}/send`);
    await setKitchen(a.itemId, 'PREPARING'); await setKitchen(a.itemId, 'READY');
    expect((await sup.post(`/orders/${a.orderId}/items/${a.itemId}/cancel`, { reason: 'Customer batal' })).status).toBe(200);
    expect(await bal(ing.id)).toBe(4800); // matang: stok tidak dikembalikan
    const portions = (await mgr.get('/recipes/portions')).body.data;
    expect(portions[0]).toMatchObject({ productName: 'Cumi Saus Padang', remaining: 1, status: 'HELD' });

    const b = await order(7, pid, 1);
    const offers = (await kasir.get(`/orders/${b.orderId}/portion-offers`)).body.data;
    expect(offers).toEqual([expect.objectContaining({ itemId: b.itemId, available: 1 })]);
    expect((await kasir.post(`/orders/${b.orderId}/send`, { usePortionItemIds: [b.itemId] })).status).toBe(200);
    expect(await bal(ing.id)).toBe(4800); // tidak dipotong lagi
    expect((await kitchenItem(b.itemId)).status).toBe('READY');
    expect((await pool.query('SELECT status, remaining FROM ready_portions')).rows[0]).toMatchObject({ status: 'USED', remaining: 0 });
    // porsi habis: tidak ditawarkan lagi dan klaim ditolak
    const c = await order(8, pid, 1);
    expect((await kasir.get(`/orders/${c.orderId}/portion-offers`)).body.data).toEqual([]);
    expect((await kasir.post(`/orders/${c.orderId}/send`, { usePortionItemIds: [c.itemId] })).body.error.code).toBe('PORTION_UNAVAILABLE');
    expect(await bal(ing.id)).toBe(4800);
    // item yang memakai porsi lalu dibatalkan mengembalikan porsi ke daftar
    expect((await sup.post(`/orders/${b.orderId}/items/${b.itemId}/cancel`, { reason: 'Batal lagi' })).status).toBe(200);
    expect((await pool.query('SELECT status, remaining FROM ready_portions')).rows[0]).toMatchObject({ status: 'HELD', remaining: 1 });
    expect(await bal(ing.id)).toBe(4800);
  });

  it('porsi kedaluwarsa tidak ditawarkan dan ditandai EXPIRED; batas waktu bisa diatur, 0 = tidak dipakai ulang', async () => {
    const { pid } = await setup();
    const sup = mgr;
    expect((await mgr.get('/recipes/settings')).body.data.readyPortionHoldMinutes).toBe(30);
    const a = await order(9, pid, 1);
    await kasir.post(`/orders/${a.orderId}/send`);
    await setKitchen(a.itemId, 'PREPARING'); await setKitchen(a.itemId, 'READY');
    await sup.post(`/orders/${a.orderId}/items/${a.itemId}/cancel`, { reason: 'Batal' });
    await pool.query(`UPDATE ready_portions SET expires_at = now() - interval '1 minute'`);
    const b = await order(10, pid, 1);
    expect((await kasir.get(`/orders/${b.orderId}/portion-offers`)).body.data).toEqual([]);
    expect((await pool.query('SELECT status FROM ready_portions')).rows[0].status).toBe('EXPIRED');
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='recipe.portion_expired'`)).rows[0].n).toBe(1);

    // pengaturan
    expect((await kasir.put('/recipes/settings', { readyPortionHoldMinutes: 10 })).status).toBe(403);
    expect((await mgr.put('/recipes/settings', { readyPortionHoldMinutes: 5000 })).status).toBe(400);
    expect((await mgr.put('/recipes/settings', { readyPortionHoldMinutes: 0 })).status).toBe(200);
    const c = await order(11, pid, 1);
    await kasir.post(`/orders/${c.orderId}/send`);
    await setKitchen(c.itemId, 'PREPARING'); await setKitchen(c.itemId, 'READY');
    await sup.post(`/orders/${c.orderId}/items/${c.itemId}/cancel`, { reason: 'Batal' });
    expect((await pool.query(`SELECT count(*)::int n FROM ready_portions`)).rows[0].n).toBe(1); // hanya yang lama
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='recipe.cooked_item_wasted'`)).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='recipe.hold_setting_changed'`)).rows[0].n).toBe(1);
  });
});

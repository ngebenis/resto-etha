import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client; let dapur: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); dapur = await new Client(app).login('dapur');
});

const bal = async (id: string) => (await pool.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [id])).rows[0]?.quantity ?? 0;

/** Order lunas 2 porsi Cumi (resep 200 g/porsi, stok awal 5000). Status dapur diatur oleh `kitchen`. */
async function paid(kitchen: 'NEW' | 'PREPARING' | 'READY' | 'SERVED') {
  const ing = (await mgr.post('/inventory/ingredients', { name: `Cumi ${randomUUID().slice(0, 4)}`, baseUnit: 'g' })).body.data;
  await mgr.post('/inventory/opname', { id: randomUUID(), note: 'saldo awal', lines: [{ ingredientId: ing.id, countedQuantity: 5000 }] });
  const pid = await productId('Cumi Saus Padang');
  await mgr.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 200 }] });
  await mgr.post(`/recipes/${pid}/confirm`);
  const orderId = randomUUID(); const itemId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(3) });
  await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: pid, quantity: 2 }] });
  await kasir.post(`/orders/${orderId}/send`);
  const k = (await pool.query<{ id: string }>('SELECT id FROM kitchen_ticket_items WHERE order_item_id=$1', [itemId])).rows[0];
  for (const st of ['PREPARING', 'READY', 'SERVED'].slice(0, kitchen === 'NEW' ? 0 : ['PREPARING', 'READY', 'SERVED'].indexOf(kitchen) + 1)) {
    expect((await dapur.patch(`/kitchen/items/${k.id}/status`, { status: st })).status).toBe(200);
  }
  const total = (await kasir.post(`/orders/${orderId}/checkout`)).body.data.total as number;
  await kasir.post('/cash-sessions/open', { openingCash: 0 });
  await kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: total });
  await mgr.post('/cash-sessions/open', { openingCash: 1_000_000 }); // refund tunai butuh shift pelaku
  expect(await bal(ing.id)).toBe(5000 - 400);
  return { ing, orderId, itemId, pid };
}
const refund = async (c: Client, orderId: string, itemId: string, qty: number, disposition?: string) => {
  const r = await c.post(`/orders/${orderId}/refunds`, { id: randomUUID(), reason: 'Pelanggan batal', items: [{ orderItemId: itemId, quantity: qty, ...(disposition ? { disposition } : {}) }] });
  return r;
};

describe('refund dan stok bahan', () => {
  it('item belum diolah: otomatis RESTOCK sebanding jumlah refund; refund kedua mengembalikan sisanya', async () => {
    const { ing, orderId, itemId } = await paid('NEW');
    const r1 = await refund(mgr, orderId, itemId, 1);
    expect(r1.status).toBe(200);
    expect(await bal(ing.id)).toBe(5000 - 400 + 200);
    expect((await pool.query('SELECT disposition FROM refund_items')).rows[0].disposition).toBe('RESTOCK');
    expect((await refund(mgr, orderId, itemId, 1)).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000);
    expect((await pool.query(`SELECT count(*)::int n FROM stock_movements WHERE kind='SALE_RETURN'`)).rows[0].n).toBe(2);
  });

  it('kirim ulang refund yang sama tidak mengembalikan stok dua kali', async () => {
    const { ing, orderId, itemId } = await paid('PREPARING');
    const body = { id: randomUUID(), reason: 'Pelanggan batal', items: [{ orderItemId: itemId, quantity: 1 }] };
    await mgr.post(`/orders/${orderId}/refunds`, body); await mgr.post(`/orders/${orderId}/refunds`, body);
    expect(await bal(ing.id)).toBe(5000 - 400 + 200);
  });

  it('item matang (READY): otomatis jadi porsi siap saji; stok tidak kembali; RESTOCK ditolak', async () => {
    const { ing, orderId, itemId } = await paid('READY');
    expect((await refund(mgr, orderId, itemId, 1, 'RESTOCK')).body.error.code).toBe('INVALID_DISPOSITION');
    expect((await refund(mgr, orderId, itemId, 1)).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000 - 400);
    const p = (await pool.query(`SELECT quantity, remaining, status FROM ready_portions WHERE source_order_item_id=$1`, [itemId])).rows[0];
    expect(p).toMatchObject({ quantity: 1, remaining: 1, status: 'HELD' });
    expect((await pool.query('SELECT disposition FROM refund_items')).rows[0].disposition).toBe('READY_PORTION');
  });

  it('item sudah disajikan (SERVED): hanya WASTE; porsi siap saji dan RESTOCK ditolak; stok tidak berubah', async () => {
    const { ing, orderId, itemId } = await paid('SERVED');
    expect((await refund(mgr, orderId, itemId, 1, 'READY_PORTION')).body.error.code).toBe('INVALID_DISPOSITION');
    expect((await refund(mgr, orderId, itemId, 1, 'RESTOCK')).body.error.code).toBe('INVALID_DISPOSITION');
    expect((await refund(mgr, orderId, itemId, 1)).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000 - 400);
    expect((await pool.query('SELECT disposition FROM refund_items')).rows[0].disposition).toBe('WASTE');
    expect((await pool.query('SELECT count(*)::int n FROM ready_portions')).rows[0].n).toBe(0);
    const a = (await pool.query(`SELECT action FROM audit_logs WHERE action IN ('recipe.cooked_item_wasted','order.refunded') ORDER BY created_at`)).rows.map((r) => r.action);
    expect(a).toEqual(['recipe.cooked_item_wasted', 'order.refunded']);
  });

  it('batas waktu porsi 0: READY dicatat terbuang, bukan porsi', async () => {
    const { orderId, itemId } = await paid('READY');
    await mgr.put('/recipes/settings', { readyPortionHoldMinutes: 0 });
    expect((await refund(mgr, orderId, itemId, 1, 'READY_PORTION')).status).toBe(200);
    expect((await pool.query('SELECT disposition FROM refund_items')).rows[0].disposition).toBe('WASTE');
    expect((await pool.query('SELECT count(*)::int n FROM ready_portions')).rows[0].n).toBe(0);
  });

  it('menu tanpa resep terkonfirmasi: refund tetap jalan, disposisi NONE, tanpa gerakan stok', async () => {
    const orderId = randomUUID(); const itemId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(5) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: await productId('Es Teh'), quantity: 1 }] });
    await kasir.post(`/orders/${orderId}/send`);
    const total = (await kasir.post(`/orders/${orderId}/checkout`)).body.data.total as number;
    await kasir.post('/cash-sessions/open', { openingCash: 0 });
    await kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: total });
    await mgr.post('/cash-sessions/open', { openingCash: 1_000_000 });
    expect((await refund(mgr, orderId, itemId, 1)).status).toBe(200);
    expect((await pool.query('SELECT disposition FROM refund_items')).rows[0].disposition).toBe('NONE');
    expect((await pool.query(`SELECT count(*)::int n FROM stock_movements WHERE kind='SALE_RETURN'`)).rows[0].n).toBe(0);
  });
});

import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
const cleanup = async () => {
  await pool.query('DELETE FROM order_item_modifiers');
  await pool.query('TRUNCATE audit_logs');
  await pool.query('DELETE FROM modifier_groups');
};
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await resetState(); await cleanup(); await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); await cleanup(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

const bal = async (id: string) => (await pool.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [id])).rows[0]?.quantity ?? 0;

/** Cumi Saus Padang: resep dasar 200 g cumi/porsi (terkonfirmasi), stok 5000 g. Modifier "Tambah cumi" +100 g dan "Tanpa cumi extra" -50 g. */
async function setup() {
  const ing = (await mgr.post('/inventory/ingredients', { name: `Cumi ${randomUUID().slice(0, 4)}`, baseUnit: 'g' })).body.data;
  await mgr.post('/inventory/opname', { id: randomUUID(), note: 'awal', lines: [{ ingredientId: ing.id, countedQuantity: 5000 }] });
  const pid = await productId('Cumi Saus Padang');
  await mgr.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 200 }] });
  await mgr.post(`/recipes/${pid}/confirm`);
  const g = (await mgr.post('/menu/modifier-groups', { name: 'Porsi', minSelect: 0, maxSelect: 2 })).body.data;
  const add = (await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Tambah cumi', priceDelta: 15000 })).body.data.modifiers[0];
  const less = (await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Porsi kecil', priceDelta: 0 })).body.data.modifiers.find((m: { name: string }) => m.name === 'Porsi kecil');
  await mgr.put(`/menu/products/${pid}/modifier-groups`, { groupIds: [g.id] });
  return { ing, pid, add, less };
}
async function sendOrder(table: number, pid: string, qty: number, modifierIds: string[]) {
  const orderId = randomUUID(); const itemId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(table) });
  expect((await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: pid, quantity: qty, modifierIds }] })).status).toBe(200);
  expect((await kasir.post(`/orders/${orderId}/send`)).status).toBe(200);
  return { orderId, itemId };
}

describe('stok modifier (nonaktif bawaan)', () => {
  it('bawaan nonaktif: aturan boleh disiapkan tetapi stok tetap hanya dari resep dasar', async () => {
    const { ing, pid, add } = await setup();
    expect((await mgr.get('/recipes/modifier-stock')).body.data.enabled).toBe(false);
    expect((await kasir.put(`/recipes/modifier-stock/${add.id}`, { items: [] })).status).toBe(403);
    expect((await mgr.put(`/recipes/modifier-stock/${add.id}`, { items: [{ ingredientId: ing.id, effect: 'ADD', quantity: 100 }] })).status).toBe(200);
    await sendOrder(1, pid, 2, [add.id]);
    expect(await bal(ing.id)).toBe(5000 - 400); // modifier diabaikan
  });

  it('izin: hanya penyetuju (inventory.approve) yang bisa mengaktifkan; tercatat di audit', async () => {
    await setup();
    expect((await kasir.put('/recipes/modifier-stock/enabled', { enabled: true })).status).toBe(403);
    expect((await mgr.put('/recipes/modifier-stock/enabled', { enabled: true })).body.data.enabled).toBe(true);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='recipe.modifier_stock_toggled'`)).rows[0].n).toBe(1);
  });

  it('aktif: ADD menambah, SUBTRACT mengurangi pemakaian; pembatalan sebelum matang mengembalikan konsumsi aktual termasuk modifier', async () => {
    const { ing, pid, add, less } = await setup();
    await mgr.put(`/recipes/modifier-stock/${add.id}`, { items: [{ ingredientId: ing.id, effect: 'ADD', quantity: 100 }] });
    await mgr.put(`/recipes/modifier-stock/${less.id}`, { items: [{ ingredientId: ing.id, effect: 'SUBTRACT', quantity: 50 }] });
    await mgr.put('/recipes/modifier-stock/enabled', { enabled: true });
    await sendOrder(1, pid, 2, [add.id]);                 // (200+100)*2 = 600
    expect(await bal(ing.id)).toBe(5000 - 600);
    const o2 = await sendOrder(2, pid, 1, [less.id]);     // 200-50 = 150
    expect(await bal(ing.id)).toBe(5000 - 600 - 150);
    // pembatalan sebelum matang mengembalikan konsumsi aktual (150)
    expect((await mgr.post(`/orders/${o2.orderId}/items/${o2.itemId}/cancel`, { reason: "salah pesan" })).status).toBe(200);
    expect(await bal(ing.id)).toBe(5000 - 600);
    expect((await pool.query('SELECT required FROM item_consumptions ORDER BY created_at LIMIT 1')).rows[0].required).toBe(600);
  });

  it('modifier tanpa resep dasar terkonfirmasi tidak memotong stok; modifier lain tidak terpengaruh', async () => {
    const { ing, add } = await setup();
    await mgr.put(`/recipes/modifier-stock/${add.id}`, { items: [{ ingredientId: ing.id, effect: 'ADD', quantity: 100 }] });
    await mgr.put('/recipes/modifier-stock/enabled', { enabled: true });
    const g = (await mgr.get('/menu/modifier-groups')).body.data[0];
    const udang = await productId('Udang Rebus');
    await mgr.put(`/menu/products/${udang}/modifier-groups`, { groupIds: [g.id] });
    await sendOrder(3, udang, 1, [add.id]);
    expect(await bal(ing.id)).toBe(5000);
  });

  it('validasi: bahan ganda ditolak; modifier tidak dikenal 404; tidak ada takaran bawaan', async () => {
    const { ing, add } = await setup();
    expect((await mgr.put(`/recipes/modifier-stock/${add.id}`, { items: [{ ingredientId: ing.id, effect: 'ADD', quantity: 1 }, { ingredientId: ing.id, effect: 'SUBTRACT', quantity: 1 }] })).body.error.code).toBe('DUPLICATE_INGREDIENT');
    expect((await mgr.put(`/recipes/modifier-stock/${randomUUID()}`, { items: [] })).status).toBe(404);
    expect((await mgr.get('/recipes/modifier-stock')).body.data.modifiers.every((m: { items: unknown[] }) => m.items.length === 0)).toBe(true);
  });
});

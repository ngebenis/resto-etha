import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let mgr: Client;
let kasir: Client;
const cleanup = async () => {
  await pool.query('DELETE FROM order_item_modifiers');
  await pool.query('TRUNCATE audit_logs');
  await pool.query('DELETE FROM modifier_groups');
};
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await resetState(); await cleanup(); await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState(); await cleanup();
  mgr = await new Client(app).login('manager');
  kasir = await new Client(app).login('kasir');
});

describe('master modifier', () => {
  it('kasir hanya melihat; manager mengelola; validasi min/max, nama unik', async () => {
    expect((await kasir.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 0, maxSelect: 1 })).status).toBe(403);
    expect((await kasir.get('/menu/modifier-groups')).status).toBe(200);
    expect((await mgr.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 2, maxSelect: 1 })).status).toBe(400);
    expect((await mgr.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 0, maxSelect: 0 })).status).toBe(400);
    const g = (await mgr.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 1, maxSelect: 1 })).body.data;
    expect(g).toMatchObject({ name: 'Level Pedas', minSelect: 1, maxSelect: 1, modifiers: [] });
    expect((await mgr.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 0, maxSelect: 1 })).body.error.code).toBe('GROUP_EXISTS');
    expect((await mgr.patch(`/menu/modifier-groups/${g.id}`, { maxSelect: 0 })).status).toBe(400);
    const m = (await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Pedas', priceDelta: 2000 })).body.data;
    expect(m.modifiers).toEqual([expect.objectContaining({ name: 'Pedas', priceDelta: 2000, isActive: true })]);
    expect((await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Pedas', priceDelta: 0 })).body.error.code).toBe('MODIFIER_EXISTS');
    expect((await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Minus', priceDelta: -1 })).status).toBe(400);
    expect((await mgr.post(`/menu/modifier-groups/${randomUUID()}/modifiers`, { name: 'X', priceDelta: 0 })).status).toBe(404);
  });

  it('produk dihubungkan ke grup; katalog memuat grup; order memakai modifier dengan harga snapshot; ubah harga tidak mengubah order lama', async () => {
    const g = (await mgr.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 1, maxSelect: 1 })).body.data;
    const pedas = (await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Pedas', priceDelta: 2000 })).body.data.modifiers[0];
    const pid = await productId('Cumi Saus Padang');
    expect((await mgr.put(`/menu/products/${pid}/modifier-groups`, { groupIds: [randomUUID()] })).status).toBe(404);
    expect((await mgr.put(`/menu/products/${pid}/modifier-groups`, { groupIds: [g.id] })).status).toBe(200);
    const cat = (await kasir.get('/menu/catalog')).body.data;
    expect(cat.modifierGroups[0]).toMatchObject({ name: 'Level Pedas', productIds: [pid] });

    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(3) });
    // modifier wajib (min 1)
    expect((await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: pid, quantity: 1 }] })).body.error.code).toBe('MODIFIER_REQUIRED');
    const ok = await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: pid, quantity: 2, modifierIds: [pedas.id] }] });
    expect(ok.status).toBe(200);
    expect(ok.body.data.subtotal).toBe(2 * (45000 + 2000));
    // naikkan harga modifier: order lama tetap
    expect((await mgr.patch(`/menu/modifiers/${pedas.id}`, { priceDelta: 5000 })).status).toBe(200);
    expect((await kasir.get(`/orders/${orderId}`)).body.data.subtotal).toBe(94000);
    // nonaktifkan modifier: tidak muncul di katalog dan tidak bisa dipesan baru
    await mgr.patch(`/menu/modifiers/${pedas.id}`, { isActive: false });
    expect((await kasir.get('/menu/catalog')).body.data.modifierGroups[0].modifiers).toEqual([]);
    expect((await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: pid, quantity: 1, modifierIds: [pedas.id] }] })).body.error.code).toBe('MODIFIER_INVALID');
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action LIKE 'menu.modifier%' OR action='menu.product.modifier_groups_set'`)).rows[0].n).toBeGreaterThanOrEqual(5);
  });

  it('antrean offline (sync) dengan modifier: harga & snapshot benar; modifier wajib yang kosong ditolak', async () => {
    const g = (await mgr.post('/menu/modifier-groups', { name: 'Level Pedas', minSelect: 1, maxSelect: 1 })).body.data;
    const pedas = (await mgr.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: 'Pedas', priceDelta: 2000 })).body.data.modifiers[0];
    const pid = await productId('Cumi Saus Padang');
    await mgr.put(`/menu/products/${pid}/modifier-groups`, { groupIds: [g.id] });
    const orderId = randomUUID(); const i1 = randomUUID(); const i2 = randomUUID();
    const mk = (type: string, entityId: string, payload: object) => ({ operationId: randomUUID(), type, entityId, payload, createdAtDevice: new Date().toISOString() });
    const r = await kasir.post('/sync/push', { operations: [
      mk('ORDER_OPEN', orderId, { id: orderId, tableId: await tableId(4) }),
      mk('ITEM_ADD', i1, { orderId, items: [{ id: i1, productId: pid, quantity: 2, seenPrice: 45000, modifierIds: [pedas.id] }] }),
      mk('ITEM_ADD', i2, { orderId, items: [{ id: i2, productId: pid, quantity: 1, seenPrice: 45000 }] }),
    ] });
    expect(r.body.data.results.map((x: { status: string }) => x.status)).toEqual(['APPLIED', 'APPLIED', 'REJECTED']);
    expect(r.body.data.results[2].code).toBe('MODIFIER_REQUIRED');
    const o = (await kasir.get(`/orders/${orderId}`)).body.data;
    expect(o.subtotal).toBe(94000);
    expect(o.items[0].modifiers).toEqual([expect.objectContaining({ name: 'Pedas', priceDelta: 2000 })]);
  });
});

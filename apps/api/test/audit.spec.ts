import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

describe('GET /audit-logs', () => {
  it('hanya untuk yang berizin audit.view; tidak ada endpoint ubah/hapus', async () => {
    expect((await kasir.get('/audit-logs')).status).toBe(403);
    expect((await kasir.get('/audit-logs/actions')).status).toBe(403);
    expect((await mgr.get('/audit-logs')).status).toBe(200);
    expect((await mgr.put('/audit-logs', {})).status).toBe(404);
    expect((await mgr.patch('/audit-logs/1', {})).status).toBe(404);
    expect((await mgr.post('/audit-logs', {})).status).toBe(404);
  });

  it('memfilter menurut awalan aksi, entitas, pelaku, pencarian teks, dan halaman berkursor', async () => {
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(1) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Es Teh'), quantity: 1 }] });
    await kasir.post(`/orders/${orderId}/send`);
    await mgr.patch(`/orders/${orderId}`, { discount: 1000, discountReason: 'promo uji' });

    const all = (await mgr.get('/audit-logs?limit=200')).body.data;
    expect(all.rows.length).toBeGreaterThanOrEqual(4);
    expect(all.rows[0].id).toBeGreaterThan(all.rows[1].id); // terbaru dulu

    const orderOnly = (await mgr.get('/audit-logs?action=order.&limit=200')).body.data.rows;
    expect(orderOnly.length).toBeGreaterThan(0);
    expect(orderOnly.every((r: { action: string }) => r.action.startsWith('order.'))).toBe(true);

    const byEntity = (await mgr.get(`/audit-logs?entityType=order&entityId=${orderId}`)).body.data.rows;
    expect(byEntity.map((r: { action: string }) => r.action)).toEqual(expect.arrayContaining(['order.created', 'order.sent_to_kitchen']));

    const disc = (await mgr.get('/audit-logs?q=promo uji')).body.data.rows;
    expect(disc).toHaveLength(1);
    expect(disc[0].action).toBe('order.discount_changed');
    expect(disc[0].actorName).toContain('Manager');

    const kasirId = (await mgr.get('/audit-logs/actors')).body.data.find((u: { username: string }) => u.username === 'kasir').id;
    const byKasir = (await mgr.get(`/audit-logs?actorId=${kasirId}&limit=200`)).body.data.rows;
    expect(byKasir.every((r: { actorId: string }) => r.actorId === kasirId)).toBe(true);

    // % dan _ diperlakukan sebagai teks biasa
    expect((await mgr.get('/audit-logs?q=%25')).body.data.rows).toHaveLength(0);

    // kursor
    const p1 = (await mgr.get('/audit-logs?limit=2')).body.data;
    expect(p1.rows).toHaveLength(2); expect(p1.nextBefore).toBe(p1.rows[1].id);
    const p2 = (await mgr.get(`/audit-logs?limit=2&before=${p1.nextBefore}`)).body.data;
    expect(p2.rows[0].id).toBeLessThan(p1.rows[1].id);

    expect((await mgr.get('/audit-logs?limit=999')).status).toBe(400);
    expect((await mgr.get('/audit-logs?from=bukan-tanggal')).status).toBe(400);
    expect((await mgr.get('/audit-logs/actions')).body.data).toEqual(expect.arrayContaining(['order.created']));
  });
});

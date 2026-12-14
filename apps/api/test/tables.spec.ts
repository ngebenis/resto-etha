import { INestApplication } from '@nestjs/common';
import { Client, pool, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(resetState);

describe('denah meja', () => {
  it('seed: 17 meja nomor 1..17 dengan status EMPTY', async () => {
    const c = await new Client(app).login('kasir');
    const r = await c.get('/tables/layout');
    expect(r.status).toBe(200);
    const nums = r.body.data.tables.map((t: { tableNumber: number }) => t.tableNumber);
    expect(nums).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    expect(r.body.data.tables.every((t: { status: string }) => t.status === 'EMPTY')).toBe(true);
  });

  it('manager menyimpan layout; revision naik; layout tersimpan di database', async () => {
    const m = await new Client(app).login('manager');
    const before = (await m.get('/tables/layout')).body.data;
    const t1 = before.tables[0];
    const r = await m.put('/tables/layout', { baseRevision: before.revision, tables: [{ id: t1.id, positionX: 500, positionY: 320, width: 120, height: 80, shape: 'RECT' }] });
    expect(r.status).toBe(200);
    expect(r.body.data.revision).toBe(before.revision + 1);
    const row = (await pool.query('SELECT position_x, position_y, shape FROM dining_tables WHERE id=$1', [t1.id])).rows[0];
    expect(row).toEqual({ position_x: 500, position_y: 320, shape: 'RECT' });
    const audit = await pool.query(`SELECT 1 FROM audit_logs WHERE action='table.layout.updated'`);
    expect(audit.rowCount).toBe(1);
  });

  it('revision usang ditolak 409 LAYOUT_CONFLICT (dua manager)', async () => {
    const m1 = await new Client(app).login('manager');
    const m2 = await new Client(app).login('owner');
    const base = (await m1.get('/tables/layout')).body.data;
    const t = base.tables[1];
    const move = (x: number) => ({ baseRevision: base.revision, tables: [{ id: t.id, positionX: x, positionY: 10, width: 100, height: 100, shape: 'SQUARE' }] });
    expect((await m1.put('/tables/layout', move(200))).status).toBe(200);
    const r = await m2.put('/tables/layout', move(300));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('LAYOUT_CONFLICT');
    expect((await pool.query('SELECT position_x FROM dining_tables WHERE id=$1', [t.id])).rows[0].position_x).toBe(200);
  });

  it('simpan bersamaan dengan revision sama: tepat satu yang berhasil', async () => {
    const m1 = await new Client(app).login('manager');
    const m2 = await new Client(app).login('owner');
    const base = (await m1.get('/tables/layout')).body.data;
    const t = base.tables[2];
    const body = (x: number) => ({ baseRevision: base.revision, tables: [{ id: t.id, positionX: x, positionY: 10, width: 100, height: 100, shape: 'SQUARE' }] });
    const [a, b] = await Promise.all([m1.put('/tables/layout', body(111)), m2.put('/tables/layout', body(222))]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('validasi layout: koordinat negatif / meja tak dikenal ditolak', async () => {
    const m = await new Client(app).login('manager');
    const base = (await m.get('/tables/layout')).body.data;
    const bad = await m.put('/tables/layout', { baseRevision: base.revision, tables: [{ id: base.tables[0].id, positionX: -5, positionY: 0, width: 100, height: 100, shape: 'SQUARE' }] });
    expect(bad.status).toBe(400);
    const unknown = await m.put('/tables/layout', { baseRevision: base.revision, tables: [{ id: '22222222-2222-4222-8222-222222222222', positionX: 5, positionY: 0, width: 100, height: 100, shape: 'SQUARE' }] });
    expect(unknown.status).toBe(400);
  });

  it('tambah meja baru, nonaktifkan/aktifkan; meja terpakai tidak bisa dinonaktifkan', async () => {
    const m = await new Client(app).login('manager');
    const base = (await m.get('/tables/layout')).body.data;
    const created = await m.post('/tables', { tableNumber: 18, areaId: base.areas[0].id, capacity: 6, shape: 'RECT' });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await m.post(`/tables/${id}/disable`)).body.data.status).toBe('DISABLED');
    expect((await m.post(`/tables/${id}/enable`)).body.data.status).toBe('EMPTY');
    const dup = await m.post('/tables', { tableNumber: 18, areaId: base.areas[0].id });
    expect(dup.status).toBe(409);

    const t1 = await tableId(1);
    await (await new Client(app).login('kasir')).post('/orders', { id: '33333333-3333-4333-8333-333333333333', tableId: t1 });
    const busy = await m.post(`/tables/${t1}/disable`);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('TABLE_IN_USE');
  });
});

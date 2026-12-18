import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config';
import { applyFloorLayout } from '../src/db/seed';
import { Client, pool, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(resetState);

describe('denah meja', () => {
  it('seed: denah standar 38 slot (meja 1, 2A/2B ... 15A/15B, 16, 17A/17B, 1T-6T) dengan status EMPTY', async () => {
    const c = await new Client(app).login('kasir');
    const r = await c.get('/tables/layout');
    expect(r.status).toBe(200);
    const t = r.body.data.tables as { tableNumber: number; tableLabel: string; status: string; positionX: number; positionY: number; width: number; height: number }[];
    expect(t.map((x) => x.tableNumber)).toEqual(Array.from({ length: 38 }, (_, i) => i + 1));
    const labels = t.map((x) => x.tableLabel);
    const expected = ['1', ...[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].flatMap((g) => [`${g}A`, `${g}B`]), '16', '17A', '17B', '1T', '2T', '3T', '4T', '5T', '6T'];
    expect(labels).toEqual(expected);
    expect(new Set(labels).size).toBe(38);
    expect(t.every((x) => x.status === 'EMPTY')).toBe(true);
    // dua slot satu meja digambar menyatu: B di kiri A, sebaris, bersebelahan
    const at = (l: string) => t.find((x) => x.tableLabel === l)!;
    for (const g of [2, 3, 4, 9, 10, 15, 17]) {
      const a = at(`${g}A`); const b = at(`${g}B`);
      expect(a.positionY).toBe(b.positionY);
      expect(b.positionX + b.width).toBeLessThanOrEqual(a.positionX);
      expect(a.positionX - (b.positionX + b.width)).toBeLessThanOrEqual(8);
    }
    // tidak ada dua meja yang saling menimpa di denah
    for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) {
      const a = t[i]; const b = t[j];
      const overlap = a.positionX < b.positionX + b.width && b.positionX < a.positionX + a.width && a.positionY < b.positionY + b.height && b.positionY < a.positionY + a.height;
      expect(overlap).toBe(false);
    }
  });

  it('label meja: unik per toko, bisa diubah manager, order membawa label; setiap slot punya order sendiri', async () => {
    const m = await new Client(app).login('manager');
    const k = await new Client(app).login('kasir');
    const lay = (await m.get('/tables/layout')).body.data.tables as { id: string; tableLabel: string }[];
    const id = (l: string) => lay.find((x) => x.tableLabel === l)!.id;
    expect((await m.patch(`/tables/${id('2A')}`, { label: '2B' })).status).toBe(409);                    // bentrok dengan slot lain
    expect((await k.patch(`/tables/${id('2A')}`, { label: 'X1' })).status).toBe(403);
    const a = (await k.post('/orders', { id: randomUUID(), tableId: id('2A') })).body.data;
    const b = (await k.post('/orders', { id: randomUUID(), tableId: id('2B') })).body.data;
    expect(a.tableLabel).toBe('2A'); expect(b.tableLabel).toBe('2B');
    expect(a.id).not.toBe(b.id);
    const states = (await k.get('/tables/layout')).body.data.tables as { tableLabel: string; status: string }[];
    expect(states.find((x) => x.tableLabel === '2A')!.status).toBe('OCCUPIED');
    expect(states.find((x) => x.tableLabel === '2B')!.status).toBe('OCCUPIED');
    expect(states.find((x) => x.tableLabel === '3A')!.status).toBe('EMPTY');
    const act = (await k.get('/orders')).body.data as { tableLabel: string }[];
    expect(act.map((o) => o.tableLabel).sort()).toEqual(['2A', '2B']);
    expect((await m.patch(`/tables/${id('1T')}`, { label: '1T-VIP' })).body.data.tableLabel).toBe('1T-VIP');
    await pool.query('DELETE FROM order_events'); await pool.query('DELETE FROM order_items'); await pool.query('DELETE FROM orders');
    await pool.query(`UPDATE dining_tables SET status='EMPTY', table_label='1T' WHERE table_number=33`);
  });

  it('db:apply-layout: memulihkan denah standar dari data lama; ditolak bila ada order aktif', async () => {
    const cfg = loadConfig();
    await pool.query(`UPDATE dining_tables SET table_label='~lama'||table_number, position_x=1, position_y=1 WHERE table_number BETWEEN 1 AND 17`);
    await applyFloorLayout(pool, cfg);
    const rows = (await pool.query('SELECT table_number, table_label, position_x FROM dining_tables ORDER BY table_number')).rows;
    expect(rows.length).toBe(38);
    expect(rows[1].table_label).toBe('2A'); expect(rows[1].position_x).not.toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='table.layout.standard_applied'`)).rows[0].n).toBeGreaterThanOrEqual(1);
    const k = await new Client(app).login('kasir');
    const tid = (await pool.query(`SELECT id FROM dining_tables WHERE table_label='4A'`)).rows[0].id;
    await k.post('/orders', { id: randomUUID(), tableId: tid });
    await expect(applyFloorLayout(pool, cfg)).rejects.toThrow(/order aktif/);
    await pool.query('DELETE FROM order_events'); await pool.query('DELETE FROM order_items'); await pool.query('DELETE FROM orders');
    await pool.query(`UPDATE dining_tables SET status='EMPTY'`);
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
    const created = await m.post('/tables', { tableNumber: 99, areaId: base.areas[0].id, capacity: 6, shape: 'RECT' });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await m.post(`/tables/${id}/disable`)).body.data.status).toBe('DISABLED');
    expect((await m.post(`/tables/${id}/enable`)).body.data.status).toBe('EMPTY');
    const dup = await m.post('/tables', { tableNumber: 99, areaId: base.areas[0].id });
    expect(dup.status).toBe(409);

    const t1 = await tableId(1);
    await (await new Client(app).login('kasir')).post('/orders', { id: '33333333-3333-4333-8333-333333333333', tableId: t1 });
    const busy = await m.post(`/tables/${t1}/disable`);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('TABLE_IN_USE');
  });
});

import { INestApplication } from '@nestjs/common';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
let mgr: Client;
let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => {
  const main = (await pool.query(`SELECT id FROM dining_areas WHERE name='Area Utama'`)).rows[0].id;
  await pool.query('UPDATE dining_tables SET area_id=$1', [main]);
  await pool.query('DELETE FROM dining_areas WHERE id<>$1', [main]);
  await pool.query(`UPDATE dining_areas SET is_active=true WHERE id=$1`, [main]);
  await app.close(); await pool.end();
});
beforeEach(async () => {
  await resetState();
  // kembalikan ke keadaan seed: hanya "Area Utama", semua meja di dalamnya
  const main = (await pool.query(`SELECT id FROM dining_areas WHERE name='Area Utama'`)).rows[0].id;
  await pool.query('UPDATE dining_tables SET area_id=$1', [main]);
  await pool.query('DELETE FROM dining_areas WHERE id<>$1', [main]);
  await pool.query('UPDATE dining_areas SET is_active=true WHERE id=$1', [main]);
  mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir');
});

const audit = async (action: string) => (await pool.query('SELECT 1 FROM audit_logs WHERE action=$1', [action])).rowCount;

describe('area meja', () => {
  it('daftar area memuat jumlah meja; kasir boleh melihat tetapi tidak mengubah', async () => {
    const r = await kasir.get('/tables/areas');
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(1);
    const n = (await pool.query('SELECT count(*)::int n FROM dining_tables')).rows[0].n;
    expect(n).toBeGreaterThanOrEqual(17);
    expect(r.body.data[0]).toMatchObject({ name: 'Area Utama', isActive: true, tableCount: n, activeTableCount: n });
    expect((await kasir.post('/tables/areas', { name: 'Teras' })).status).toBe(403);
  });

  it('buat area: tercatat di audit, revisi layout naik, nama unik (tanpa beda huruf besar/kecil)', async () => {
    const rev0 = (await mgr.get('/tables/layout')).body.data.revision;
    const r = await mgr.post('/tables/areas', { name: '  Teras  ' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ name: 'Teras', isActive: true, tableCount: 0 });
    expect((await mgr.get('/tables/layout')).body.data.revision).toBe(rev0 + 1);
    expect(await audit('area.created')).toBe(1);
    const dup = await mgr.post('/tables/areas', { name: 'teras' });
    expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('AREA_NAME_EXISTS');
    expect((await mgr.post('/tables/areas', { name: '   ' })).status).toBe(400);
    expect((await mgr.get('/tables/layout')).body.data.areas.map((a: { name: string }) => a.name)).toEqual(['Area Utama', 'Teras']);
  });

  it('ubah nama dan urutan; nama bentrok ditolak', async () => {
    const teras = (await mgr.post('/tables/areas', { name: 'Teras' })).body.data;
    const r = await mgr.patch(`/tables/areas/${teras.id}`, { name: 'Lantai 2', sortOrder: 0 });
    expect(r.body.data).toMatchObject({ name: 'Lantai 2', sortOrder: 0 });
    expect((await mgr.patch(`/tables/areas/${teras.id}`, { name: 'area utama' })).body.error.code).toBe('AREA_NAME_EXISTS');
    expect((await mgr.patch('/tables/areas/00000000-0000-4000-8000-000000000000', { name: 'x' })).status).toBe(404);
    expect(await audit('area.updated')).toBe(1);
  });

  it('pindah meja ke area lain; area nonaktif tidak bisa dipakai', async () => {
    const teras = (await mgr.post('/tables/areas', { name: 'Teras' })).body.data;
    const t = (await mgr.get('/tables')).body.data[0];
    const r = await mgr.patch(`/tables/${t.id}`, { areaId: teras.id });
    expect(r.body.data.areaId).toBe(teras.id);
    expect((await mgr.get('/tables/areas')).body.data.find((a: { id: string }) => a.id === teras.id)).toMatchObject({ tableCount: 1, activeTableCount: 1 });
    // nonaktifkan area kosong lain dan coba pindahkan ke sana
    const gudang = (await mgr.post('/tables/areas', { name: 'Gudang' })).body.data;
    expect((await mgr.post(`/tables/areas/${gudang.id}/deactivate`)).body.data.isActive).toBe(false);
    const bad = await mgr.patch(`/tables/${t.id}`, { areaId: gudang.id });
    expect(bad.status).toBe(409); expect(bad.body.error.code).toBe('AREA_INACTIVE');
    expect((await mgr.post('/tables', { tableNumber: 40, areaId: gudang.id })).body.error.code).toBe('AREA_INACTIVE');
    // area nonaktif tidak tampil di denah
    expect((await mgr.get('/tables/layout')).body.data.areas.map((a: { name: string }) => a.name)).not.toContain('Gudang');
  });

  it('area dengan meja aktif tidak bisa dinonaktifkan; setelah meja dinonaktifkan/dipindah baru bisa; area terakhir dilindungi', async () => {
    const main = (await mgr.get('/tables/areas')).body.data[0];
    const teras = (await mgr.post('/tables/areas', { name: 'Teras' })).body.data;
    const t = (await mgr.get('/tables')).body.data[0];
    await mgr.patch(`/tables/${t.id}`, { areaId: teras.id });
    const busy = await mgr.post(`/tables/areas/${teras.id}/deactivate`);
    expect(busy.status).toBe(409); expect(busy.body.error.code).toBe('AREA_HAS_ACTIVE_TABLES');
    await mgr.patch(`/tables/${t.id}`, { areaId: main.id });
    expect((await mgr.post(`/tables/areas/${teras.id}/deactivate`)).body.data.isActive).toBe(false);
    expect(await audit('area.deactivated')).toBe(1);
    // area terakhir yang aktif tidak boleh dinonaktifkan
    for (const x of (await mgr.get('/tables')).body.data) await mgr.post(`/tables/${x.id}/disable`);
    const last = await mgr.post(`/tables/areas/${main.id}/deactivate`);
    expect(last.status).toBe(409); expect(last.body.error.code).toBe('LAST_AREA');
    // idempoten: menonaktifkan lagi tidak error dan tidak menambah audit
    expect((await mgr.post(`/tables/areas/${teras.id}/deactivate`)).status).toBe(200);
    expect(await audit('area.deactivated')).toBe(1);
  });

  it('meja di area nonaktif tidak bisa diaktifkan sebelum area diaktifkan lagi', async () => {
    const main = (await mgr.get('/tables/areas')).body.data[0];
    const teras = (await mgr.post('/tables/areas', { name: 'Teras' })).body.data;
    const t = (await mgr.get('/tables')).body.data[0];
    await mgr.patch(`/tables/${t.id}`, { areaId: teras.id });
    await mgr.post(`/tables/${t.id}/disable`);
    await mgr.post(`/tables/areas/${teras.id}/deactivate`);
    const r = await mgr.post(`/tables/${t.id}/enable`);
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('AREA_INACTIVE');
    await mgr.post(`/tables/areas/${teras.id}/activate`);
    expect((await mgr.post(`/tables/${t.id}/enable`)).body.data.status).toBe('EMPTY');
    expect(main.id).toBeTruthy();
  });
});

import { INestApplication } from '@nestjs/common';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
let owner: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await clean(); await app.close(); await pool.end(); });
const clean = async () => {
  await pool.query('TRUNCATE audit_logs, refresh_tokens');
  await pool.query(`DELETE FROM users WHERE username LIKE 'tes\\_%'`);
  await pool.query(`DELETE FROM roles WHERE code LIKE 'TES\\_%'`);
};
beforeEach(async () => { await resetState(); await clean(); owner = await new Client(app).login('owner'); });

const PW = 'Kepiting-asam-2026';
const mk = (c: Client, username: string, roleCodes: string[]) => c.post('/users', { username, fullName: `Uji ${username}`, password: PW, roleCodes });
const loginAs = async (u: string) => new Client(app).login(u, PW);

describe('buat & ubah pengguna', () => {
  it('owner membuat pengguna; validasi, duplikat, password lemah, role tak dikenal; audit tanpa password', async () => {
    const r = await mk(owner, 'tes_kasir2', ['CASHIER']);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ username: 'tes_kasir2', roles: ['CASHIER'] });
    expect((await mk(owner, 'tes_kasir2', ['CASHIER'])).body.error.code).toBe('USER_EXISTS');
    expect((await mk(owner, 'Tes Besar', ['CASHIER'])).status).toBe(400);
    expect((await owner.post('/users', { username: 'tes_lemah', fullName: 'Lemah', password: '12345678', roleCodes: ['CASHIER'] })).body.error.code).toBe('WEAK_PASSWORD');
    expect((await mk(owner, 'tes_x', ['NGAWUR'])).body.error.code).toBe('ROLE_INVALID');
    expect((await mk(owner, 'tes_y', [])).body.error.code).toBe('ROLE_INVALID');
    const kasir2 = await loginAs('tes_kasir2');
    expect((await kasir2.get('/users')).status).toBe(403);
    const log = (await pool.query(`SELECT metadata::text m FROM audit_logs WHERE action='user.created'`)).rows[0].m;
    expect(log).not.toContain(PW);
  });

  it('ubah role mencabut sesi; tidak bisa mengosongkan role; kasir tidak boleh mengelola', async () => {
    const u = (await mk(owner, 'tes_a', ['CASHIER'])).body.data;
    const kasirA = await loginAs('tes_a');
    expect((await kasirA.post('/users', { username: 'tes_z', fullName: 'Z Z', password: PW, roleCodes: ['CASHIER'] })).status).toBe(403);
    expect((await owner.patch(`/users/${u.id}`, { roleCodes: [] })).body.error.code).toBe('ROLE_INVALID');
    expect((await owner.patch(`/users/${u.id}`, { fullName: 'Nama Baru', roleCodes: ['KITCHEN'] })).status).toBe(200);
    const roles = (await owner.get('/users')).body.data.find((x: { id: string }) => x.id === u.id);
    expect(roles).toMatchObject({ fullName: 'Nama Baru', roles: ['KITCHEN'] });
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='user.roles_changed'`)).rows[0].n).toBe(1);
  });

  it('cegah eskalasi hak: HR/Admin (user.manage) tidak boleh memberi role di atas izinnya', async () => {
    await mk(owner, 'tes_hr', ['HR_ADMIN']);
    const hr = await loginAs('tes_hr');
    const r = await mk(hr, 'tes_boss', ['MANAGER']);
    expect(r.status).toBe(403); expect(r.body.error.code).toBe('FORBIDDEN_ROLE');
    expect((await mk(hr, 'tes_hr2', ['HR_ADMIN'])).status).toBe(200);
    const k = (await mk(owner, 'tes_k', ['MANAGER'])).body.data;
    expect((await hr.patch(`/users/${k.id}`, { roleCodes: ['HR_ADMIN'] })).body.error.code).toBe('FORBIDDEN_ROLE'); // mencabut role yang lebih tinggi
    expect((await hr.get('/roles')).status).toBe(403); // HR tidak punya role.manage
  });
});

describe('role & izin', () => {
  it('daftar role+izin; buat role kustom; atur izin; tidak boleh memberi izin yang tidak dimiliki; audit', async () => {
    const roles = (await owner.get('/roles')).body.data as { code: string; permissions: string[]; isSystem: boolean }[];
    expect(roles.map((r) => r.code)).toEqual(expect.arrayContaining(['OWNER', 'MANAGER', 'CASHIER']));
    expect((await owner.get('/permissions')).body.data).toContain('payroll.pay');
    const r = await owner.post('/roles', { code: 'TES_RUNNER', name: 'Runner', permissions: ['table.view', 'order.create'] });
    expect(r.status).toBe(200);
    expect((await owner.post('/roles', { code: 'TES_RUNNER', name: 'Dobel', permissions: [] })).body.error.code).toBe('ROLE_EXISTS');
    expect((await owner.post('/roles', { code: 'tes_kecil', name: 'x', permissions: [] })).status).toBe(400);
    expect((await owner.post('/roles', { code: 'TES_BAD', name: 'Bad', permissions: ['bukan.izin'] })).status).toBe(400);
    const u = (await mk(owner, 'tes_run', ['TES_RUNNER'])).body.data;
    const run = await loginAs('tes_run');
    expect((await run.get('/tables')).status).toBe(200);
    expect((await run.get('/menu/catalog')).status).toBe(403);
    // izin berlaku segera tanpa login ulang
    expect((await owner.put(`/roles/${r.body.data.id}/permissions`, { permissions: ['table.view', 'menu.view'] })).status).toBe(200);
    expect((await run.get('/menu/catalog')).status).toBe(200);
    expect((await owner.put(`/roles/${r.body.data.id}/permissions`, { permissions: ['bukan.izin'] })).status).toBe(400);
    expect((await pool.query(`SELECT metadata FROM audit_logs WHERE action='role.permissions_changed'`)).rows[0].metadata).toMatchObject({ added: ['menu.view'], removed: ['order.create'] });
    expect(u.id).toBeTruthy();
  });

  it('role.manage tanpa izin penuh tidak bisa memberi izin di luar miliknya; selalu tersisa admin', async () => {
    // role pengelola terbatas: hanya role.manage + table.view
    const lim = (await owner.post('/roles', { code: 'TES_LIMIT', name: 'Terbatas', permissions: ['role.manage', 'table.view'] })).body.data;
    await mk(owner, 'tes_lim', ['TES_LIMIT']);
    const c = await loginAs('tes_lim');
    expect((await c.post('/roles', { code: 'TES_X', name: 'Xx', permissions: ['payroll.pay'] })).body.error.code).toBe('FORBIDDEN_ROLE');
    expect((await c.put(`/roles/${lim.id}/permissions`, { permissions: ['role.manage', 'table.view', 'payroll.pay'] })).body.error.code).toBe('FORBIDDEN_ROLE');
    // mencabut role.manage dari semua role yang ada = tidak ada admin tersisa -> ditolak
    const rows = (await owner.get('/roles')).body.data as { id: string; code: string; permissions: string[] }[];
    for (const r of rows.filter((x) => x.permissions.includes('role.manage') && x.code !== 'TES_LIMIT')) {
      const res = await owner.put(`/roles/${r.id}/permissions`, { permissions: r.permissions.filter((p) => p !== 'role.manage') });
      expect(res.status).toBe(200);
    }
    // sekarang hanya TES_LIMIT (pengguna tes_lim) yang punya role.manage; mencabutnya harus ditolak
    expect((await c.put(`/roles/${lim.id}/permissions`, { permissions: ['table.view'] })).body.error.code).toBe('LAST_ADMIN');
    // pulihkan izin role sistem
    for (const r of rows.filter((x) => x.permissions.includes('role.manage') && x.code !== 'TES_LIMIT')) await pool.query(`INSERT INTO role_permissions(role_id, permission_code) VALUES ($1,'role.manage') ON CONFLICT DO NOTHING`, [r.id]);
  });
});

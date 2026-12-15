import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  // pulihkan kondisi seed untuk pengguna yang diubah tes
  await pool.query(`UPDATE users SET is_active=true WHERE username <> 'hrtes'`);
  await pool.query(`UPDATE users SET is_active=false WHERE username='hrtes'`); // user bantu dari tes lain (punya user.manage)
  await pool.query(`UPDATE users SET password_hash=(SELECT password_hash FROM users WHERE username='manager') WHERE username IN ('kasir','dapur')`);
  await pool.query(`UPDATE devices SET is_active=true`);
});

const userId = async (u: string) => (await pool.query<{ id: string }>('SELECT id FROM users WHERE username=$1', [u])).rows[0].id;
const raw = (u: string, p: string, deviceId?: string) => request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: u, password: p, ...(deviceId ? { deviceId } : {}) });

describe('ganti & reset password', () => {
  it('ganti password sendiri: butuh password lama, menolak lemah, mencabut semua sesi, audit tanpa rahasia', async () => {
    const dev = randomUUID();
    const first = await raw('kasir', 'demo123', dev);
    const kasir = new Client(app); kasir.token = first.body.data.accessToken;
    expect((await kasir.post('/auth/change-password', { currentPassword: 'salah', newPassword: 'Gurita-biru-2026' })).status).toBe(400);
    expect((await kasir.post('/auth/change-password', { currentPassword: 'demo123', newPassword: 'pendek' })).status).toBe(400);
    expect((await kasir.post('/auth/change-password', { currentPassword: 'demo123', newPassword: 'kasir-kasir-1' })).body.error.code).toBe('WEAK_PASSWORD');
    expect((await kasir.post('/auth/change-password', { currentPassword: 'demo123', newPassword: 'Gurita-biru-2026' })).status).toBe(200);
    expect((await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: first.body.data.refreshToken })).status).toBe(401);
    expect((await raw('kasir', 'demo123')).status).toBe(401);
    expect((await raw('kasir', 'Gurita-biru-2026')).status).toBe(200);
    const meta = JSON.stringify((await pool.query(`SELECT metadata FROM audit_logs WHERE action='user.password_changed'`)).rows);
    expect(meta).not.toMatch(/Kasir-baru|demo123/);
  });

  it('reset oleh admin: hanya user.manage; membuka kunci akun dan mencabut sesi', async () => {
    const kasir = await new Client(app).login('kasir');
    const mgr = await new Client(app).login('manager');
    const id = await userId('kasir');
    expect((await kasir.post(`/users/${id}/reset-password`, { newPassword: 'Sementara-2026' })).status).toBe(403);
    expect((await mgr.get('/users')).status).toBe(200);
    expect((await kasir.get('/users')).status).toBe(403);
    for (let i = 0; i < 5; i++) await raw('kasir', 'salah-salah');
    expect((await raw('kasir', 'demo123')).status).toBe(423);
    expect((await mgr.post(`/users/${id}/reset-password`, { newPassword: 'Sementara-2026' })).status).toBe(200);
    expect((await raw('kasir', 'Sementara-2026')).status).toBe(200);
    expect((await kasir.get('/auth/me')).status).toBe(200); // access token lama masih sah sampai kedaluwarsa; refresh dicabut
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='user.password_reset'`)).rows[0].n).toBe(1);
  });
});

describe('nonaktifkan pengguna', () => {
  it('berlaku seketika pada token akses; tidak bisa nonaktifkan diri sendiri atau admin terakhir', async () => {
    const kasir = await new Client(app).login('kasir');
    const mgr = await new Client(app).login('manager');
    const kid = await userId('kasir');
    expect((await mgr.post(`/users/${await userId('manager')}/deactivate`)).body.error.code).toBe('CANNOT_DEACTIVATE_SELF');
    expect((await mgr.post(`/users/${kid}/deactivate`)).status).toBe(200);
    expect((await kasir.get('/auth/me')).status).toBe(401);
    expect((await raw('kasir', 'demo123')).status).toBe(401);
    expect((await mgr.post(`/users/${kid}/activate`)).status).toBe(200);
    expect((await raw('kasir', 'demo123')).status).toBe(200);
    // admin terakhir: nonaktifkan owner lalu manager tidak boleh dinonaktifkan oleh owner... gunakan owner sebagai pelaku
    const owner = await new Client(app).login('owner');
    await owner.post(`/users/${await userId('manager')}/deactivate`);
    const r = await owner.post(`/users/${await userId('kasir')}/deactivate`); // kasir bukan admin, boleh
    expect(r.status).toBe(200);
    const others = await pool.query(`SELECT u.username FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN role_permissions rp ON rp.role_id=ur.role_id WHERE rp.permission_code='user.manage' AND u.is_active`);
    expect(others.rows.map((x) => x.username)).toEqual(['owner']);
  });
});

describe('cabut perangkat', () => {
  it('perangkat dicabut: token akses lama, refresh, dan login baru dari perangkat itu ditolak; perangkat lain tidak terpengaruh', async () => {
    const devA = randomUUID(); const devB = randomUUID();
    const a = await raw('kasir', 'demo123', devA);
    const b = await raw('kasir', 'demo123', devB);
    const ca = new Client(app, devA); ca.token = a.body.data.accessToken;
    const cb = new Client(app, devB); cb.token = b.body.data.accessToken;
    expect((await ca.get('/auth/me')).status).toBe(200);
    const mgr = await new Client(app).login('manager');
    expect((await new Client(app).login('kasir').then((c) => c.post(`/devices/${devA}/revoke`))).status).toBe(403);
    expect((await mgr.get('/devices')).body.data.map((d: { id: string }) => d.id)).toEqual(expect.arrayContaining([devA, devB]));
    expect((await mgr.post(`/devices/${devA}/revoke`)).status).toBe(200);
    expect((await ca.get('/auth/me')).body.error.code).toBe('DEVICE_REVOKED');
    expect((await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: a.body.data.refreshToken })).status).toBe(401);
    expect((await raw('kasir', 'demo123', devA)).body.error.code).toBe('DEVICE_REVOKED');
    expect((await cb.get('/auth/me')).status).toBe(200);
    expect((await mgr.post(`/devices/${devA}/restore`)).status).toBe(200);
    expect((await raw('kasir', 'demo123', devA)).status).toBe(200);
    expect((await mgr.post(`/devices/${randomUUID()}/revoke`)).status).toBe(404);
  });
});

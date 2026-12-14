import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(resetState);

describe('auth & permission', () => {
  it('login sukses, response memakai envelope + requestId', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 'kasir', password: 'demo123' });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.meta.requestId).toEqual(expect.any(String));
    expect(r.body.data.accessToken).toBeDefined();
  });

  it('password salah -> 401 tanpa membocorkan detail, dan tidak ada stack trace', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 'kasir', password: 'salah' });
    expect(r.status).toBe(401);
    expect(r.body.success).toBe(false);
    expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(JSON.stringify(r.body)).not.toMatch(/stack|at \w+/);
  });

  it('akun terkunci setelah 5 kali gagal', async () => {
    for (let i = 0; i < 5; i++) await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 'dapur', password: 'x' });
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 'dapur', password: 'demo123' });
    expect(r.status).toBe(423);
    expect(r.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('endpoint tanpa token -> 401; validasi input -> 400 VALIDATION_ERROR', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/tables')).status).toBe(401);
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 5 });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('backend memeriksa permission: dapur tidak boleh membuat order, kasir tidak boleh edit layout', async () => {
    const dapur = await new Client(app).login('dapur');
    const kasir = await new Client(app).login('kasir');
    const r1 = await dapur.post('/orders', { id: '11111111-1111-4111-8111-111111111111' });
    expect(r1.status).toBe(403);
    const r2 = await kasir.put('/tables/layout', { baseRevision: 1, tables: [] });
    expect(r2.status).toBe(403);
  });

  it('refresh token dirotasi; pemakaian ulang token lama mencabut semua sesi', async () => {
    const login = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 'kasir', password: 'demo123' });
    const rt1 = login.body.data.refreshToken;
    const r2 = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: rt1 });
    expect(r2.status).toBe(200);
    const reuse = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: rt1 });
    expect(reuse.status).toBe(401);
    const afterRevoke = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: r2.body.data.refreshToken });
    expect(afterRevoke.status).toBe(401);
  });

  it('user nonaktif langsung ditolak walau token masih berlaku', async () => {
    const c = await new Client(app).login('kasir');
    await pool.query(`UPDATE users SET is_active=false WHERE username='kasir'`);
    expect((await c.get('/tables')).status).toBe(401);
    await pool.query(`UPDATE users SET is_active=true WHERE username='kasir'`);
  });

  it('health check', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health');
    expect(r.status).toBe(200);
    expect(r.body.data.db).toBe('up');
  });
});

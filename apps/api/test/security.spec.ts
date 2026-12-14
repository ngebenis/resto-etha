import { INestApplication } from '@nestjs/common';
import { DiscoveryService, ModulesContainer, Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { loadConfig } from '../src/config';
import { IS_PUBLIC, PERMS_KEY } from '../src/common/request-context';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); });

/** Semua route terdaftar: [METHOD path, public?, permissions]. */
function routes() {
  const reflector = new Reflector();
  const out: { key: string; pub: boolean; perms: string[] }[] = [];
  for (const w of new DiscoveryService(app.get(ModulesContainer)).getControllers()) {
    const proto = w.metatype?.prototype as Record<string, unknown> | undefined;
    if (!proto || !w.metatype) continue;
    const base = Reflect.getMetadata('path', w.metatype) as string;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const fn = proto[name] as (...a: unknown[]) => unknown;
      if (name === 'constructor' || typeof fn !== 'function') continue;
      const method = Reflect.getMetadata('method', fn) as number | undefined;
      if (method === undefined) continue;
      const path = Reflect.getMetadata('path', fn) as string;
      const verb = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'][method];
      const pub = !!reflector.getAllAndOverride<boolean>(IS_PUBLIC, [fn, w.metatype]);
      const perms = reflector.getAllAndOverride<string[]>(PERMS_KEY, [fn, w.metatype]) ?? [];
      out.push({ key: `${verb} /${[base, path].filter((x) => x && x !== '/').join('/')}`, pub, perms });
    }
  }
  return out;
}

// Route yang sengaja hanya butuh login (data milik sendiri atau data master untuk operasional).
// Menambah route baru tanpa izin akan membuat tes ini gagal sampai route ditinjau dan didaftarkan di sini.
const LOGIN_ONLY = new Set([
  'GET /auth/me', 'POST /auth/change-password',
  'POST /payments', // izin dicek di service menurut metode (payment.cash / payment.qris.verify); diuji di bawah
]);
const PUBLIC = new Set(['POST /auth/login', 'POST /auth/refresh', 'POST /auth/logout', 'GET /health']);

describe('audit route', () => {
  it('setiap route mutasi/sensitif memiliki izin; route publik hanya yang terdaftar', () => {
    const rs = routes();
    expect(rs.length).toBeGreaterThan(80);
    const pub = rs.filter((r) => r.pub).map((r) => r.key).sort();
    expect(pub).toEqual([...PUBLIC].sort());
    const noPerm = rs.filter((r) => !r.pub && r.perms.length === 0).map((r) => r.key);
    const mutating = noPerm.filter((k) => !k.startsWith('GET '));
    // Mutasi tanpa izin eksplisit hanya boleh yang terdaftar (mis. order/pembayaran dicek di service lewat peran kasir).
    console.log('Route login-saja (tanpa izin eksplisit):\n' + noPerm.join('\n'));
    expect(mutating.filter((k) => !LOGIN_ONLY.has(k))).toEqual([]);
  });
});

describe('izin pembayaran per metode', () => {
  it('dapur tidak bisa membuat pembayaran tunai maupun QRIS', async () => {
    const dapur = await new Client(app).login('dapur');
    for (const method of ['CASH', 'QRIS_STATIC']) {
      const r = await dapur.post('/payments', { id: randomUUID(), orderId: randomUUID(), method, tenderedAmount: 1000 });
      expect(r.status).toBe(403);
    }
  });
});

describe('autentikasi semua route', () => {
  it('tanpa token semua route non-publik menjawab 401 (bukan 200/500)', async () => {
    const rs = routes().filter((r) => !r.pub);
    const bad: string[] = [];
    for (const r of rs) {
      const [verb, path] = r.key.split(' ');
      const url = '/api/v1' + path.replace(/:[A-Za-z]+/g, randomUUID());
      const res = await (request(app.getHttpServer()) as unknown as Record<string, (u: string) => request.Test>)[verb.toLowerCase()](url).send({});
      if (res.status !== 401) bad.push(`${r.key} -> ${res.status}`);
    }
    expect(bad).toEqual([]);
  });

  it('token palsu/rusak/kedaluwarsa ditolak', async () => {
    const http = app.getHttpServer();
    for (const t of ['abc', 'Bearer', 'Bearer x.y.z']) {
      const r = await request(http).get('/api/v1/auth/me').set('Authorization', t);
      expect(r.status).toBe(401);
    }
    const jwt = await import('jsonwebtoken');
    const forged = jwt.sign({ sub: randomUUID() }, 'secret-salah');
    expect((await request(http).get('/api/v1/auth/me').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
    const expired = jwt.sign({ sub: randomUUID(), exp: Math.floor(Date.now() / 1000) - 10 }, loadConfig().jwtAccessSecret);
    expect((await request(http).get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`)).status).toBe(401);
    // alg none
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: randomUUID() })).toString('base64url')}.`;
    expect((await request(http).get('/api/v1/auth/me').set('Authorization', `Bearer ${none}`)).status).toBe(401);
  });
});

describe('header & kebocoran informasi', () => {
  it('header keamanan ada, X-Powered-By tidak, API tidak di-cache, galat tanpa stack trace', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-powered-by']).toBeUndefined();
    const bad = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 1 });
    expect(JSON.stringify(bad.body)).not.toMatch(/\bat\s+\S+\s+\(|node_modules|\.ts:\d+/);
  });

  it('CORS hanya untuk origin terdaftar', async () => {
    const ok = await request(app.getHttpServer()).get('/api/v1/health').set('Origin', loadConfig().corsOrigins[0]);
    expect(ok.headers['access-control-allow-origin']).toBe(loadConfig().corsOrigins[0]);
    const evil = await request(app.getHttpServer()).get('/api/v1/health').set('Origin', 'http://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('login tidak membedakan user tak ada vs password salah; hash/password tidak bocor di respons atau audit', async () => {
    const http = app.getHttpServer();
    const a = await request(http).post('/api/v1/auth/login').send({ username: 'tidak-ada', password: 'x' });
    const b = await request(http).post('/api/v1/auth/login').send({ username: 'kasir', password: 'salah-salah' });
    expect(a.status).toBe(401); expect(b.status).toBe(401);
    expect(a.body.error.message).toBe(b.body.error.message);
    const k = await new Client(app).login('kasir');
    const me = JSON.stringify((await k.get('/auth/me')).body);
    expect(me).not.toMatch(/password|hash/i);
    const meta = JSON.stringify((await pool.query('SELECT metadata FROM audit_logs')).rows);
    expect(meta).not.toMatch(/demo123|\$2[aby]\$|refreshToken|accessToken/);
  });

  it('body berlebih/properti asing ditolak oleh validasi', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ username: 'kasir', password: 'demo123', isAdmin: true });
    expect(r.status).toBe(400);
  });
});

describe('SQL injection', () => {
  it('parameter query/body berisi payload SQL tidak merusak data dan tidak menghasilkan 500', async () => {
    const mgr = await new Client(app).login('manager');
    const before = (await pool.query('SELECT count(*)::int n FROM orders')).rows[0].n;
    const payload = "'; DROP TABLE orders; --";
    for (const u of [`/reports/sales?from=${encodeURIComponent(payload)}`, `/expenses?status=${encodeURIComponent(payload)}`, `/expenses?categoryId=${encodeURIComponent(payload)}`,
      `/inventory/ingredients?q=${encodeURIComponent(payload)}`, `/orders?status=${encodeURIComponent(payload)}`]) {
      const r = await mgr.get(u);
      expect(r.status).not.toBe(500);
    }
    expect((await mgr.post('/inventory/ingredients', { name: payload, baseUnit: 'g' })).status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM orders')).rows[0].n).toBe(before);
  });
});

describe('konfigurasi production', () => {
  const prod = { NODE_ENV: 'production', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: 'http://192.168.1.10:8080' };
  it('menolak secret default/pendek/sama dan CORS *, mematikan swagger secara default', () => {
    expect(() => loadConfig({ ...prod, JWT_ACCESS_SECRET: undefined })).toThrow(/JWT/);
    expect(() => loadConfig({ ...prod, JWT_ACCESS_SECRET: 'pendek' })).toThrow(/32/);
    expect(() => loadConfig({ ...prod, JWT_REFRESH_SECRET: prod.JWT_ACCESS_SECRET })).toThrow(/berbeda/);
    expect(() => loadConfig({ ...prod, CORS_ORIGINS: '*' })).toThrow(/CORS/);
    const ok = loadConfig(prod);
    expect(ok.swaggerEnabled).toBe(false);
    expect(ok.seedDemo).toBe(false);
    expect(loadConfig({ ...prod, SWAGGER_ENABLED: 'true' }).swaggerEnabled).toBe(true);
  });
});

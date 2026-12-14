/* Uji performa API terhadap DB volume besar (hasil perf-seed). Memulai API sendiri di port 3100 lalu menghentikannya.
 * Pemakaian: node scripts/perf-test.cjs   (setelah: node scripts/perf-seed.cjs)
 * Ambang (p95): endpoint operasional < 150 ms, laporan < 1500 ms, di bawah beban 3 tablet bersamaan. Angka tergantung mesin. */
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const DB = process.env.PERF_DB || 'resto_perf';
const PORT = 3100, URL_ = `http://localhost:${PORT}/api/v1`;
const OPS_P95 = Number(process.env.OPS_P95_MS || 150), REPORT_P95 = Number(process.env.REPORT_P95_MS || 1500);
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

(async () => {
  const api = spawn('node', ['--require', 'ts-node/register/transpile-only', 'src/main.ts'], { cwd: 'apps/api', stdio: 'ignore',
    env: { ...process.env, API_PORT: String(PORT), DATABASE_URL: `postgresql://resto:resto_dev@localhost:5432/${DB}`, NODE_ENV: 'development', PRINT_WORKER: 'false', LOGIN_RATE_PER_MIN: '10000' } });
  let failed = false;
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${URL_}/health`)).ok) break; } catch { /* belum siap */ } await new Promise((r) => setTimeout(r, 500)); }
    const login = async (u) => (await (await fetch(`${URL_}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo123', deviceId: randomUUID() }) })).json()).data.accessToken;
    const mgr = await login('manager'), kasir = await login('kasir');
    const get = async (path, token) => { const t = performance.now(); const r = await fetch(`${URL_}${path}`, { headers: { authorization: `Bearer ${token}` } }); await r.arrayBuffer(); return { ms: performance.now() - t, status: r.status }; };
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 89 * 864e5).toISOString().slice(0, 10);
    const rep = ['dashboard', 'sales', 'products', 'products?by=category', 'payments', 'cashiers', 'voids', 'expenses', 'shifts', 'inventory']
      .map((p) => `/reports/${p}${p.includes('?') ? '&' : '?'}${p === 'dashboard' ? `date=${today}` : `from=${from}&to=${today}`}`);
    const ops = [['/tables', kasir], ['/tables/layout', kasir], ['/menu/catalog', kasir], ['/kitchen/tickets', mgr]];

    console.log('== Sekuensial (20x tiap endpoint), DB:', DB);
    const rows = [];
    for (const [path, token, limit] of [...ops.map(([p, t]) => [p, t, OPS_P95]), ...rep.map((p) => [p, mgr, REPORT_P95])]) {
      const ms = []; let bad = 0;
      for (let i = 0; i < 20; i++) { const r = await get(path, token); ms.push(r.ms); if (r.status !== 200) bad++; }
      const p95 = pct(ms, 0.95); const ok = bad === 0 && p95 < limit; if (!ok) failed = true;
      rows.push(`${ok ? '✓' : '✗'} ${path.padEnd(58)} p50 ${pct(ms, 0.5).toFixed(0).padStart(5)} ms  p95 ${p95.toFixed(0).padStart(5)} ms  (batas ${limit}${bad ? `, ${bad} non-200` : ''})`);
    }
    console.log(rows.join('\n'));

    console.log('\n== Beban bersamaan: 3 tablet x polling operasional + 1 manager membuka laporan, 15 detik');
    const end = Date.now() + 15000; const opsMs = [], repMs = []; let errors = 0;
    const tablet = async () => { while (Date.now() < end) for (const [p, t] of ops) { const r = await get(p, t); opsMs.push(r.ms); if (r.status !== 200) errors++; } };
    const manager = async () => { while (Date.now() < end) for (const p of rep) { const r = await get(p, mgr); repMs.push(r.ms); if (r.status !== 200) errors++; } };
    await Promise.all([tablet(), tablet(), tablet(), manager()]);
    const o95 = pct(opsMs, 0.95), r95 = pct(repMs, 0.95);
    console.log(`operasional: ${opsMs.length} request, p50 ${pct(opsMs, 0.5).toFixed(0)} ms, p95 ${o95.toFixed(0)} ms, maks ${Math.max(...opsMs).toFixed(0)} ms`);
    console.log(`laporan    : ${repMs.length} request, p50 ${pct(repMs, 0.5).toFixed(0)} ms, p95 ${r95.toFixed(0)} ms`);
    console.log(`galat non-200: ${errors}`);
    // Saat laporan berat berjalan, operasional kasir boleh melambat tetapi tidak lebih dari 3x batas.
    if (errors > 0 || o95 > OPS_P95 * 3 || r95 > REPORT_P95 * 2) failed = true;
  } finally { api.kill(); }
  console.log(failed ? '\nUJI PERFORMA GAGAL (lihat baris ✗)' : '\nUJI PERFORMA LULUS');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

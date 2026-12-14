/* Data volume untuk uji performa — HANYA ke database terpisah (default resto_perf), tidak pernah ke DB utama.
 * Pemakaian: node scripts/perf-seed.cjs [jumlah_order=30000] [hari=180]
 * Membuat DB, migrasi + seed demo, lalu isi order LUNAS sintetis (3 item, 1 pembayaran) dengan generate_series. */
const { Pool } = require('pg');
const { execSync } = require('node:child_process');
const N = Number(process.argv[2] || 30000), DAYS = Number(process.argv[3] || 180);
const base = process.env.PERF_BASE_URL || 'postgresql://resto:resto_dev@localhost:5432';
const DB = process.env.PERF_DB || 'resto_perf';
if (!/perf/.test(DB)) throw new Error('PERF_DB harus mengandung "perf" (pengaman agar tidak menyentuh DB utama)');
(async () => {
  const admin = new Pool({ connectionString: `${base}/postgres` });
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  const env = { ...process.env, DATABASE_URL: `${base}/${DB}`, NODE_ENV: 'development', SEED_DEMO: 'true' };
  execSync('npx tsx src/db/cli.ts up && npx tsx src/db/cli.ts seed', { cwd: 'apps/api', env, stdio: 'inherit' });
  const db = new Pool({ connectionString: `${base}/${DB}` });
  const t0 = Date.now();
  await db.query(`
    WITH s AS (SELECT id store_id FROM stores LIMIT 1), u AS (SELECT id FROM users WHERE username='kasir'),
    g AS (SELECT n, now() - (random()*${DAYS}||' days')::interval - (random()*'12 hours'::interval) AS t FROM generate_series(1,${N}) n),
    o AS (INSERT INTO orders(id, store_id, order_no, status, subtotal, total, created_by, created_at, closed_at, updated_at)
      SELECT gen_random_uuid(), s.store_id, 'P-'||g.n, 'PAID', 0, 0, u.id, g.t, g.t + interval '40 minutes', g.t + interval '40 minutes' FROM g, s, u RETURNING id, order_no, created_at)
    SELECT count(*) FROM o`);
  await db.query(`
    INSERT INTO order_items(id, order_id, product_id, product_name, unit_price, quantity, status, line_total)
    SELECT gen_random_uuid(), o.id, p.id, p.name, p.price, q, 'SENT', p.price*q
      FROM orders o CROSS JOIN LATERAL (SELECT id, name, price FROM products ORDER BY random() LIMIT 3) p CROSS JOIN LATERAL (SELECT 1+floor(random()*3)::int q) x
     WHERE o.order_no LIKE 'P-%'`);
  await db.query(`UPDATE orders o SET subtotal=t.s, total=t.s FROM (SELECT order_id, sum(line_total) s FROM order_items GROUP BY order_id) t WHERE t.order_id=o.id AND o.order_no LIKE 'P-%'`);
  await db.query(`
    INSERT INTO payments(id, store_id, order_id, method, status, amount, tendered_amount, change_amount, created_by, verified_by, verified_at, created_at)
    SELECT gen_random_uuid(), o.store_id, o.id, m, 'VERIFIED', o.total, CASE WHEN m='CASH' THEN o.total END, CASE WHEN m='CASH' THEN 0 END, o.created_by, o.created_by, o.closed_at, o.closed_at
      FROM orders o CROSS JOIN LATERAL (SELECT CASE WHEN random()<0.6 THEN 'CASH' ELSE 'QRIS_STATIC' END m) x WHERE o.order_no LIKE 'P-%' AND o.total > 0`);
  await db.query('ANALYZE');
  const c = (await db.query('SELECT (SELECT count(*) FROM orders) o, (SELECT count(*) FROM order_items) i, (SELECT count(*) FROM payments) p')).rows[0];
  console.log(`perf-seed OK: ${c.o} order, ${c.i} item, ${c.p} pembayaran di ${DB} (${Date.now() - t0} ms)`);
  await db.end();
})().catch((e) => { console.error(e); process.exit(1); });

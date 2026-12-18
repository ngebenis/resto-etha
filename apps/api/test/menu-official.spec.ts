import { Pool } from 'pg';
import { loadConfig } from '../src/config';
import { applyOfficialMenu, OFFICIAL_MENU } from '../src/db/menu-official';

describe('menu resmi', () => {
  const cfg = loadConfig();
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  // Spec lain memakai menu contoh pada database yang sama: kembalikan produk/kategori ke kondisi semula.
  let snap: { products: Array<Record<string, unknown>>; cats: Array<Record<string, unknown>> };
  beforeAll(async () => {
    snap = { products: (await pool.query('SELECT * FROM products')).rows, cats: (await pool.query('SELECT * FROM product_categories')).rows };
  });
  afterAll(async () => {
    const ids = snap.products.map((p) => p.id);
    await pool.query('DELETE FROM product_price_history WHERE product_id <> ALL($1::uuid[])', [ids]);
    await pool.query('DELETE FROM products WHERE id <> ALL($1::uuid[])', [ids]);
    for (const p of snap.products) {
      await pool.query('UPDATE products SET category_id=$2, station_id=$3, price=$4, description=$5, is_sample=$6, is_active=$7, is_available=$8 WHERE id=$1',
        [p.id, p.category_id, p.station_id, p.price, p.description, p.is_sample, p.is_active, p.is_available]);
    }
    await pool.query('DELETE FROM product_categories WHERE id <> ALL($1::uuid[])', [snap.cats.map((c) => c.id)]);
    for (const c of snap.cats) await pool.query('UPDATE product_categories SET sort_order=$2, is_active=$3 WHERE id=$1', [c.id, c.sort_order, c.is_active]);
    await pool.end();
  });
  const N = OFFICIAL_MENU.reduce((n, g) => n + g.items.length, 0);

  it('data menu: 89 produk (81 berharga + 8 kepiting tanpa harga), nama unik', () => {
    expect(N).toBe(89);
    const names = OFFICIAL_MENU.flatMap((g) => g.items.map((i) => i[0]));
    expect(new Set(names).size).toBe(N);
    for (const g of OFFICIAL_MENU) for (const [_n, p, u] of g.items) expect(Number.isInteger(p) && (u ? p === 0 : p > 0)).toBe(true);
  });

  it('mengganti menu contoh, aman diulang, tidak menimpa harga owner dan produk buatan owner', async () => {
    const store = (await pool.query(`SELECT id FROM stores WHERE code='resto-etha'`)).rows[0].id;
    const cat = (await pool.query(`SELECT id FROM product_categories WHERE store_id=$1 LIMIT 1`, [store])).rows[0].id;
    await pool.query(`INSERT INTO products(store_id, category_id, name, price, is_sample) VALUES ($1,$2,'Produk Owner Uji',12345,false) ON CONFLICT DO NOTHING`, [store, cat]);
    const sampleBefore = (await pool.query(`SELECT count(*)::int n FROM products WHERE store_id=$1 AND is_sample AND is_active`, [store])).rows[0].n;
    expect(sampleBefore).toBeGreaterThan(0);

    const r1 = await applyOfficialMenu(pool);
    expect(r1.created + r1.converted).toBe(N);
    const q = async (sql: string) => (await pool.query(sql.replace(/\$S/g, `'${store}'`))).rows;
    expect((await q(`SELECT count(*)::int n FROM products WHERE store_id=$S AND is_sample AND is_active`))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM products WHERE store_id=$S AND NOT is_sample AND is_active AND name <> 'Produk Owner Uji'`))[0].n).toBe(N);
    const nasi = (await q(`SELECT price::float8 p, is_sample FROM products WHERE store_id=$S AND name='Nasi Putih'`))[0];
    expect(nasi).toEqual({ p: 8000, is_sample: false });
    const kep = (await q(`SELECT count(*)::int n FROM products WHERE store_id=$S AND name LIKE 'Kepiting %' AND price=0 AND NOT is_available`))[0].n;
    expect(kep).toBe(8);
    const bar = (await q(`SELECT s.name FROM products p JOIN kitchen_stations s ON s.id=p.station_id WHERE p.store_id=$S AND p.name='Es Teh'`))[0];
    expect(bar.name).toBe('Dapur Minuman');
    expect((await q(`SELECT is_active FROM products WHERE store_id=$S AND name='Produk Owner Uji'`))[0].is_active).toBe(true);
    expect((await q(`SELECT count(*)::int n FROM products WHERE store_id=$S AND name='Cumi Saus Padang' AND NOT is_active`))[0].n).toBe(1);

    await pool.query(`UPDATE products SET price=9000 WHERE store_id=$1 AND name='Nasi Putih'`, [store]);
    const r2 = await applyOfficialMenu(pool);
    expect(r2.created + r2.converted + r2.deactivated).toBe(0);
    expect(r2.kept).toBe(N);
    expect((await q(`SELECT price::float8 p FROM products WHERE store_id=$S AND name='Nasi Putih'`))[0].p).toBe(9000);
    expect((await q(`SELECT count(*)::int n FROM audit_logs WHERE store_id=$S AND action='menu.official_applied'`))[0].n).toBeGreaterThanOrEqual(2);
  });
});

import { Pool } from 'pg';

/**
 * Menu resmi Santiga Seafood Abeng (dari file menu yang diberikan owner). Harga dalam Rupiah.
 * Menu bertanda "A/ B" pada lembar menu dipecah menjadi produk terpisah agar dapur melihat pesanan yang jelas.
 * Item per ons / per ekor: jumlah pesanan = jumlah ons/ekor.
 * Kepiting: harga mengikuti pasar dan stok tidak selalu ada, jadi dibuat harga 0 dan TIDAK TERSEDIA (elemen ketiga = true).
 * Owner mengisi harga lalu menekan "Tersedia" di Admin saat kepiting ada; server menolak menjual produk tidak tersedia.
 */
export const OFFICIAL_MENU: Array<{ category: string; bar?: boolean; items: Array<[string, number, boolean?]> }> = [
  { category: 'Nasi / Mie / Bihun / Kwetiau', items: [
    ['Nasi Putih', 8000], ['Nasi Putih Setengah', 5000], ['Nasi Goreng Seafood', 50000],
    ['Mie Goreng Seafood', 50000], ['Mie Kuah Seafood', 50000], ['Bihun Goreng Seafood', 50000], ['Bihun Kuah Seafood', 50000],
    ['Kwetiau Goreng Seafood', 50000], ['Kwetiau Kuah Seafood', 50000], ['Kwetiau Siram Seafood', 65000], ['Ifumie Seafood', 65000] ] },
  { category: 'Sayuran', items: [
    ['Kangkung Polos', 25000], ['Kangkung Terasi', 25000], ['Kangkung Seafood', 55000], ['Kangkung Hot Plate', 75000],
    ['Cap Cai Seafood', 65000], ['Mun Tahu', 65000], ['Sapo Tahu Seafood', 65000], ['Fuyung Hai', 65000], ['Brokoli Saos Tiram', 65000],
    ['Sup Asparagus Ayam', 65000], ['Sup Jagung Ayam', 65000], ['Sup Tahu Baso Ikan', 65000], ['Toge Cah', 25000] ] },
  { category: 'Ayam', items: [
    ['Ayam Saos Mentega', 65000], ['Ayam Saos Tiram', 65000], ['Ayam Saos Padang', 65000], ['Ayam Asam Manis', 65000],
    ['Ayam Kluyuk', 65000], ['Ayam Cah Jamur', 65000], ['Ayam Lada Garam', 65000], ['Ayam Goreng Bawang Putih', 65000] ] },
  { category: 'Udang', items: [
    ['Udang Rebus', 65000], ['Udang Mayonaise', 65000], ['Udang Saos Mentega', 105000], ['Udang Saos Tiram', 105000],
    ['Udang Saos Padang', 105000], ['Udang Asam Manis', 105000], ['Udang Goreng Tepung', 105000], ['Udang Telor Asin', 105000],
    ['Udang Lada Hitam', 105000], ['Udang Bakar', 105000] ] },
  { category: 'Kerang', items: [
    ['Kerang Rebus', 40000], ['Kerang Saos Padang', 65000], ['Kerang Bakar', 65000], ['Kerang Bawang Putih', 65000] ] },
  { category: 'Cumi', items: [
    ['Cumi Saos Mentega', 105000], ['Cumi Saos Tiram', 105000], ['Cumi Saos Padang', 105000], ['Cumi Asam Manis', 105000],
    ['Cumi Goreng Tepung', 105000], ['Cumi Telor Asin', 105000], ['Cumi Lada Hitam', 105000], ['Cumi Bakar', 105000] ] },
  { category: 'Ikan Bakar / Goreng', items: [
    ['Ikan Baronang (per ons)', 20000], ['Ikan Kakap (per ons)', 20000], ['Ikan Bawal (per ons)', 20000], ['Ikan Kuwe (per ons)', 20000],
    ['Ikan Krapu (per ons)', 20000], ['Ikan Ayam Ayam (per ekor)', 100000], ['Ikan Gurame (per ekor)', 150000] ] },
  { category: 'Ikan Masak', items: [
    ['Tim Ikan Krapu (per ons)', 20000], ['Tim Ikan Kakap (per ons)', 20000], ['Ikan Krapu Tahu Tausi (per ons)', 20000],
    ['Ikan Krapu Telor Asin (per ons)', 20000], ['Ikan Krapu Lada Hitam (per ons)', 20000],
    ['Ikan Gurame Asam Manis (per ekor)', 150000], ['Ikan Gurame Telor Asin (per ekor)', 150000], ['Ikan Gurame Cabe Garam (per ekor)', 150000] ] },
  { category: 'Kepiting', items: [
    ['Kepiting Rebus', 0, true], ['Kepiting Bakar', 0, true], ['Kepiting Saos Padang', 0, true], ['Kepiting Saos Mentega', 0, true],
    ['Kepiting Lada Hitam', 0, true], ['Kepiting Saos Tiram', 0, true], ['Kepiting Telor Asin', 0, true], ['Kepiting Goreng Bawang Putih', 0, true] ] },
  { category: 'Mantau', items: [['Mantau', 25000]] },
  { category: 'Minuman', bar: true, items: [
    ['Es Teh', 5000], ['Es Batu', 5000], ['Teh Manis Hangat', 8000], ['Es Teh Manis', 8000], ['Jeruk Hangat', 20000], ['Es Jeruk', 20000],
    ['Teh Pucuk', 8000], ['Le Mineral', 8000], ['Es Lemon Tea', 20000], ['Es Kopi Hitam Nescafe Ice', 15000], ['Coca Cola', 15000] ] },
];

const STORE_CODE = 'resto-etha';

/**
 * Pasang menu resmi ke database yang sudah ada. Satu transaksi, aman dijalankan ulang:
 *  - produk bernama sama yang masih berstatus contoh/demo menjadi produk resmi (riwayat order tetap menempel);
 *  - produk resmi yang sudah ada TIDAK ditimpa (harga yang diubah owner di Admin tetap);
 *  - produk contoh/demo lain dinonaktifkan (tidak dihapus: order lama masih merujuknya);
 *  - produk buatan owner (bukan contoh) tidak disentuh.
 */
export async function applyOfficialMenu(pool: Pool, log: (m: string) => void = () => undefined): Promise<{ created: number; converted: number; deactivated: number; kept: number }> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const store = (await c.query<{ id: string }>('SELECT id FROM stores WHERE code=$1 FOR UPDATE', [STORE_CODE])).rows[0]?.id;
    if (!store) throw new Error('Toko belum ada: jalankan db:seed dulu');
    const st = async (name: string) => (await c.query<{ id: string }>(
      `INSERT INTO kitchen_stations(store_id, name) VALUES ($1,$2) ON CONFLICT (store_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store, name])).rows[0].id;
    const kitchen = await st('Dapur Utama'); const bar = await st('Dapur Minuman');
    let created = 0; let converted = 0; let kept = 0; let order = 0;
    const officialNames: string[] = [];
    const officialCats: string[] = [];
    for (const g of OFFICIAL_MENU) {
      const catId = (await c.query<{ id: string }>(
        `INSERT INTO product_categories(store_id, name, sort_order) VALUES ($1,$2,$3)
         ON CONFLICT (store_id, name) DO UPDATE SET sort_order = EXCLUDED.sort_order, is_active = true RETURNING id`, [store, g.category, order++])).rows[0].id;
      officialCats.push(g.category);
      for (const [name, price, unavailable] of g.items) {
        officialNames.push(name);
        const ex = (await c.query<{ id: string; is_sample: boolean; price: number }>('SELECT id, is_sample, price::float8 AS price FROM products WHERE store_id=$1 AND name=$2', [store, name])).rows[0];
        const station = g.bar ? bar : kitchen;
        if (!ex) {
          const id = (await c.query<{ id: string }>(
            `INSERT INTO products(store_id, category_id, station_id, name, description, price, is_sample, is_available) VALUES ($1,$2,$3,$4,$6,$5,false,$7) RETURNING id`,
            [store, catId, station, name, price, unavailable ? 'Harga menyesuaikan pasar: isi harga lalu tandai Tersedia di Admin' : '', !unavailable])).rows[0].id;
          await c.query('INSERT INTO product_price_history(product_id, old_price, new_price) VALUES ($1,NULL,$2)', [id, price]);
          created++;
        } else if (ex.is_sample) {
          await c.query(`UPDATE products SET category_id=$2, station_id=$3, price=$4, description='', is_sample=false, is_active=true, is_available=$5, updated_at=now() WHERE id=$1`,
            [ex.id, catId, station, price, !unavailable]);
          if (ex.price !== price) await c.query('INSERT INTO product_price_history(product_id, old_price, new_price) VALUES ($1,$2,$3)', [ex.id, ex.price, price]);
          converted++;
        } else {
          kept++;
        }
      }
    }
    const deact = await c.query(
      `UPDATE products SET is_active=false, is_available=false, updated_at=now()
        WHERE store_id=$1 AND is_sample AND is_active AND NOT (name = ANY($2::text[]))`, [store, officialNames]);
    await c.query(
      `UPDATE product_categories pc SET is_active=false
        WHERE pc.store_id=$1 AND pc.is_active AND NOT (pc.name = ANY($2::text[]))
          AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id=pc.id AND p.is_active)`, [store, officialCats]);
    const res = { created, converted, deactivated: deact.rowCount ?? 0, kept };
    await c.query(`INSERT INTO audit_logs(store_id, action, entity_type, entity_id, metadata) VALUES ($1::uuid,'menu.official_applied','store',$1::text,$2::jsonb)`, [store, JSON.stringify(res)]);
    await c.query('COMMIT');
    log(`menu resmi: ${created} ditambahkan, ${converted} contoh diubah jadi resmi, ${res.deactivated} contoh dinonaktifkan, ${kept} sudah ada`);
    return res;
  } catch (e) {
    await c.query('ROLLBACK'); throw e;
  } finally { c.release(); }
}

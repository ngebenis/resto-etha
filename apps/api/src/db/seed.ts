import { buildFloorLayout } from './floor-layout';
import { applyOfficialMenu } from './menu-official';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { PERMISSIONS, Permission } from '@resto/shared';
import { AppConfig } from '../config';

const ALL = [...PERMISSIONS] as Permission[];
const ROLE_DEFS: Record<string, { name: string; perms: Permission[] }> = {
  OWNER: { name: 'Owner', perms: ALL },
  MANAGER: { name: 'Manager', perms: ALL.filter((p) => p !== 'role.manage' && p !== 'inventory.costing') },
  SUPERVISOR: {
    name: 'Supervisor',
    perms: ['table.view', 'menu.view', 'order.create', 'order.update', 'order.cancel_item', 'order.discount', 'order.move_table', 'order.split_merge', 'order.refund',
      'kitchen.view', 'payment.cash', 'payment.qris.verify', 'cash_session.manage', 'report.view', 'print.reprint', 'inventory.view', 'inventory.waste', 'inventory.approve', 'expense.create', 'expense.approve', 'cash.movement', 'bank.view', 'consignment.record'],
  },
  CASHIER: {
    name: 'Cashier',
    perms: ['table.view', 'menu.view', 'order.create', 'order.update', 'order.move_table', 'order.split_merge', 'kitchen.view', 'payment.cash', 'payment.qris.verify', 'cash_session.manage', 'print.reprint', 'expense.create', 'consignment.record', 'cash.movement', 'bank.view'],
  },
  KITCHEN: { name: 'Kitchen', perms: ['kitchen.view', 'kitchen.update', 'menu.view', 'table.view'] },
  INVENTORY: { name: 'Inventory', perms: ['menu.view', 'inventory.view', 'inventory.manage', 'inventory.waste'] },
  HR_ADMIN: { name: 'HR/Admin', perms: ['user.manage', 'hr.view', 'hr.manage'] },
};

export const CASH_EXPENSE_CATEGORIES: [string, 'FOOD' | 'PETTY_CASH'][] = [
  ['Belanja bahan makanan (tunai)', 'FOOD'],
  ['Biaya charity/sumbangan', 'PETTY_CASH'], ['Pengamen & peminta-minta', 'PETTY_CASH'], ['Iuran keamanan (preman)', 'PETTY_CASH'],
  ['Es batu', 'PETTY_CASH'], ['Arang', 'PETTY_CASH'], ['Gaji musik', 'PETTY_CASH'], ['Gaji tukang parkir', 'PETTY_CASH'], ['Gaji satpam', 'PETTY_CASH'],
];

export const STORE_CODE = 'resto-etha';

export async function seed(pool: Pool, cfg: AppConfig, log: (m: string) => void = () => undefined) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const store = (await c.query<{ id: string }>(
      `INSERT INTO stores(code, name, timezone) VALUES ($1,'Santiga Seafood Abeng',$2)
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [STORE_CODE, cfg.timezone])).rows[0].id;

    for (const p of PERMISSIONS) {
      await c.query('INSERT INTO permissions(code) VALUES ($1) ON CONFLICT DO NOTHING', [p]);
    }
    const roleIds: Record<string, string> = {};
    for (const [code, def] of Object.entries(ROLE_DEFS)) {
      const id = (await c.query<{ id: string }>(
        `INSERT INTO roles(store_id, code, name, is_system) VALUES ($1,$2,$3,true)
         ON CONFLICT (store_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store, code, def.name])).rows[0].id;
      roleIds[code] = id;
      // Hanya menambah permission default; tidak menghapus penyesuaian yang dibuat owner.
      for (const perm of def.perms) {
        await c.query('INSERT INTO role_permissions(role_id, permission_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, perm]);
      }
    }

    for (const [code, name] of [['g', 'Gram'], ['kg', 'Kilogram'], ['ml', 'Mililiter'], ['l', 'Liter'], ['pcs', 'Buah/Pcs']]) {
      await c.query('INSERT INTO units_of_measure(code, name) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING', [code, name]);
    }

    const area = (await c.query<{ id: string }>(
      `INSERT INTO dining_areas(store_id, name) VALUES ($1,'Area Utama')
       ON CONFLICT (store_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store])).rows[0].id;
    // Denah standar Resto Etha (38 slot meja, lihat floor-layout.ts). Hanya menambah yang belum ada; tidak menimpa posisi/label yang sudah diatur.
    for (const t of buildFloorLayout()) {
      await c.query(
        `INSERT INTO dining_tables(store_id, area_id, table_number, table_label, capacity, shape, position_x, position_y, width, height)
         VALUES ($1,$2,$3,$4,$5,'RECT',$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [store, area, t.n, t.label, t.capacity, t.x, t.y, t.w, t.h]);
    }
    const station = (await c.query<{ id: string }>(
      `INSERT INTO kitchen_stations(store_id, name) VALUES ($1,'Dapur Utama')
       ON CONFLICT (store_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store])).rows[0].id;
    const barStation = (await c.query<{ id: string }>(
      `INSERT INTO kitchen_stations(store_id, name) VALUES ($1,'Dapur Minuman')
       ON CONFLICT (store_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store])).rows[0].id;

    // Pajak/service: dibuat NONAKTIF dengan 0% sampai owner menetapkan kebijakan resmi.
    await c.query(`INSERT INTO charge_rules(store_id, code, name, kind, rate_bps, basis, is_active)
      VALUES ($1,'SERVICE','Service Charge','SERVICE',0,'SUBTOTAL',false),
             ($1,'PB1','Pajak Restoran','TAX',0,'SUBTOTAL_PLUS_SERVICE',false) ON CONFLICT (store_id, code) DO NOTHING`, [store]);

    // Kategori pengeluaran uang cash yang disebut owner (bukan contoh; owner dapat mengubah/menonaktifkan lewat API).
    // "Gaji karyawan" dan "Bonus" sengaja tidak ada: dibayar lewat modul Gaji (payroll) agar tidak tercatat ganda.
    for (const [n, grp] of CASH_EXPENSE_CATEGORIES) {
      await c.query('INSERT INTO expense_categories(store_id, name, is_sample, expense_group) VALUES ($1,$2,false,$3) ON CONFLICT (store_id, name) DO NOTHING', [store, n, grp]);
    }

    const ownerPw = cfg.seedOwnerPassword ?? (cfg.nodeEnv === 'production' ? undefined : 'owner123');
    if (ownerPw) {
      await upsertUser(c, store, roleIds.OWNER, 'owner', 'Owner', ownerPw);
    } else {
      log('SEED_OWNER_PASSWORD tidak diset pada production: user owner TIDAK dibuat');
    }

    if (cfg.seedDemo) {
      await upsertUser(c, store, roleIds.MANAGER, 'manager', 'Manager (demo)', 'demo123');
      await upsertUser(c, store, roleIds.CASHIER, 'kasir', 'Kasir (demo)', 'demo123');
      await upsertUser(c, store, roleIds.KITCHEN, 'dapur', 'Dapur (demo)', 'demo123');
      await seedSampleMenu(c, store, station, barStation);
      for (const n of ['BBM', 'Keperluan kecil', 'Live music', 'Pengamen', 'Operasional lainnya']) {
        await c.query('INSERT INTO expense_categories(store_id, name, is_sample) VALUES ($1,$2,true) ON CONFLICT (store_id, name) DO NOTHING', [store, n]);
      }
      log('seed demo: user manager/kasir/dapur (password demo123) + menu CONTOH');
    }
    await c.query('COMMIT');
    if (!cfg.seedDemo) await applyOfficialMenu(pool, log); // production: menu resmi; demo/dev tetap memakai menu contoh
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

async function upsertUser(c: { query: Pool['query'] }, store: string, roleId: string, username: string, fullName: string, password: string) {
  const existing = await c.query('SELECT id FROM users WHERE store_id=$1 AND username=$2', [store, username]);
  let id: string;
  if (existing.rows[0]) {
    id = existing.rows[0].id; // jangan timpa password user yang sudah ada
  } else {
    const hash = await bcrypt.hash(password, 10);
    id = (await c.query(`INSERT INTO users(store_id, username, full_name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id`,
      [store, username, fullName, hash])).rows[0].id;
  }
  await c.query('INSERT INTO user_roles(user_id, role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, roleId]);
}

// DATA CONTOH: nama dari pembahasan, HARGA ADALAH PLACEHOLDER DEMO (bukan harga resmi).
const SAMPLE_MENU: Record<string, Array<[string, number]>> = {
  Makanan: [['Nasi Putih', 5000], ['Cumi Saus Padang', 45000], ['Udang Telur Asin', 60000], ['Kangkung Terasi', 25000], ['Cap Cay Seafood', 40000], ['Udang Rebus', 55000]],
  Minuman: [['Es Teh', 5000], ['Es Tawar', 2000], ['Aqua Dingin', 6000], ['Le Minerale', 6000]],
};

async function seedSampleMenu(c: { query: Pool['query'] }, store: string, station: string, barStation: string) {
  let order = 0;
  for (const [cat, items] of Object.entries(SAMPLE_MENU)) {
    const catId = (await c.query(
      `INSERT INTO product_categories(store_id, name, sort_order) VALUES ($1,$2,$3)
       ON CONFLICT (store_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store, cat, order++])).rows[0].id;
    for (const [name, price] of items) {
      await c.query(
        `INSERT INTO products(store_id, category_id, station_id, name, description, price, is_sample)
         VALUES ($1,$2,$3,$4,'[CONTOH/DEMO] Harga placeholder, bukan harga resmi',$5,true) ON CONFLICT (store_id, name) DO NOTHING`,
        [store, catId, cat === 'Minuman' ? barStation : station, name, price]);
    }
  }
  // Riwayat harga awal (dipakai untuk memvalidasi harga yang dilihat perangkat offline).
  await c.query(
    `INSERT INTO product_price_history(product_id, old_price, new_price)
     SELECT p.id, NULL, p.price FROM products p WHERE p.store_id=$1
        AND NOT EXISTS (SELECT 1 FROM product_price_history h WHERE h.product_id=p.id AND h.new_price=p.price)`, [store]);
}

/**
 * Terapkan denah standar Resto Etha ke database yang sudah berisi meja lama (mis. 17 meja demo bernomor 1-17):
 * mengubah label, posisi, ukuran, dan bentuk meja nomor 1-38 dan menambahkan yang belum ada. Meja di luar 1-38 tidak disentuh.
 * Ditolak bila ada order aktif (OPEN/WAITING_PAYMENT) agar tidak mengubah arti meja yang sedang dipakai.
 */
export async function applyFloorLayout(pool: Pool, cfg: AppConfig, log: (m: string) => void = () => undefined): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const store = (await c.query<{ id: string }>('SELECT id FROM stores WHERE code=$1 FOR UPDATE', [STORE_CODE])).rows[0]?.id;
    if (!store) throw new Error('Toko belum ada: jalankan db:seed dulu');
    const active = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE store_id=$1 AND status IN ('OPEN','WAITING_PAYMENT')`, [store])).rows[0].n;
    if (active > 0) throw new Error(`Masih ada ${active} order aktif. Selesaikan atau batalkan dulu, lalu ulangi.`);
    const area = (await c.query<{ id: string }>(
      `INSERT INTO dining_areas(store_id, name) VALUES ($1,'Area Utama') ON CONFLICT (store_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [store])).rows[0].id;
    // label sementara agar tidak bentrok saat tukar posisi
    await c.query(`UPDATE dining_tables SET table_label = '~' || table_number::text WHERE store_id=$1 AND table_number BETWEEN 1 AND 38`, [store]);
    let created = 0; let updated = 0;
    for (const t of buildFloorLayout()) {
      const r = await c.query(
        `UPDATE dining_tables SET table_label=$3, area_id=$4, shape='RECT', position_x=$5, position_y=$6, width=$7, height=$8, status = CASE WHEN status='DISABLED' THEN 'EMPTY' ELSE status END,
                layout_version = layout_version + 1, updated_at = now()
          WHERE store_id=$1 AND table_number=$2`, [store, t.n, t.label, area, t.x, t.y, t.w, t.h]);
      if (r.rowCount) { updated++; continue; }
      await c.query(
        `INSERT INTO dining_tables(store_id, area_id, table_number, table_label, capacity, shape, position_x, position_y, width, height) VALUES ($1,$2,$3,$4,$5,'RECT',$6,$7,$8,$9)`,
        [store, area, t.n, t.label, t.capacity, t.x, t.y, t.w, t.h]);
      created++;
    }
    const rev = (await c.query<{ r: number }>('UPDATE stores SET layout_revision = layout_revision + 1 WHERE id=$1 RETURNING layout_revision AS r', [store])).rows[0].r;
    await c.query(`INSERT INTO audit_logs(store_id, action, entity_type, entity_id, metadata) VALUES ($1::uuid,'table.layout.standard_applied','store',$1::text,$2::jsonb)`, [store, JSON.stringify({ revision: rev, updated, created })]);
    await c.query('COMMIT');
    log(`denah standar diterapkan: ${updated} meja diperbarui, ${created} ditambahkan (revisi ${rev})`);
  } catch (e) {
    await c.query('ROLLBACK'); throw e;
  } finally { c.release(); }
}

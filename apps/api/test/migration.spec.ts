import './env';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { AppConfig, loadConfig } from '../src/config';
import { migrateDown, migrateUp } from '../src/db/migrator';
import { seed } from '../src/db/seed';

const admin = new Pool({ connectionString: process.env.DATABASE_URL });
const DB = 'resto_etha_migtest';
let pool: Pool;
let cfg: AppConfig;

beforeAll(async () => {
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(`CREATE DATABASE ${DB}`);
  cfg = loadConfig();
  pool = new Pool({ connectionString: process.env.DATABASE_URL!.replace(/\/[^/]+$/, `/${DB}`) });
});
afterAll(async () => {
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.end();
});

describe('migrasi & constraint pada database kosong', () => {
  it('up -> seed (dua kali, idempotent) -> down -> up', async () => {
    expect(await migrateUp(pool)).toEqual(['0001_init', '0002_refunds', '0003_sync', '0004_printing', '0005_inventory', '0006_expenses', '0007_payroll', '0008_payroll_meals', '0009_split_merge', '0010_recipes', '0011_bluetooth_printers', '0012_printer_columns', '0013_cashflow_bank', '0014_non_cash_costs', '0015_consignment', '0016_expense_groups', '0017_cash_out_bank_import', '0018_expense_attachments', '0019_cash_approval_requests', '0020_refund_disposition', '0021_modifier_stock', '0022_costing', '0023_table_labels', '0024_store_name', '0025_printer_logo']);
    expect(await migrateUp(pool)).toEqual([]);
    await seed(pool, cfg);
    await seed(pool, cfg);
    expect((await pool.query('SELECT count(*)::int n FROM dining_tables')).rows[0].n).toBe(38);
    expect((await pool.query('SELECT count(*)::int n FROM roles')).rows[0].n).toBe(7);
    expect((await pool.query('SELECT count(*)::int n FROM units_of_measure')).rows[0].n).toBe(5);
    expect((await pool.query('SELECT count(*)::int n FROM users')).rows[0].n).toBe(4);
    expect(await migrateDown(pool)).toBe('0025_printer_logo');
    expect(await migrateDown(pool)).toBe('0024_store_name');
    expect(await migrateDown(pool)).toBe('0023_table_labels');
    expect(await migrateDown(pool)).toBe('0022_costing');
    expect(await migrateDown(pool)).toBe('0021_modifier_stock');
    expect(await migrateDown(pool)).toBe('0020_refund_disposition');
    expect(await migrateDown(pool)).toBe('0019_cash_approval_requests');
    expect(await migrateDown(pool)).toBe('0018_expense_attachments');
    expect(await migrateDown(pool)).toBe('0017_cash_out_bank_import');
    expect(await migrateDown(pool)).toBe('0016_expense_groups');
    expect(await migrateDown(pool)).toBe('0015_consignment');
    expect(await migrateDown(pool)).toBe('0014_non_cash_costs');
    expect(await migrateDown(pool)).toBe('0013_cashflow_bank');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name IN ('bank_accounts','bank_entries','cash_movements','bank_reconciliations')`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0012_printer_columns');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='printers' AND column_name='columns'`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0011_bluetooth_printers');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='printers' AND column_name IN ('transport','owner_device_id')`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0010_recipes');
    expect(await migrateDown(pool)).toBe('0009_split_merge');
    expect(await migrateDown(pool)).toBe('0008_payroll_meals');
    expect(await migrateDown(pool)).toBe('0007_payroll');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name IN ('employees','payroll_payouts')`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0006_expenses');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name='expenses'`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0005_inventory');
    expect(await migrateDown(pool)).toBe('0004_printing');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name IN ('printers','print_jobs')`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0003_sync');
    expect(await migrateDown(pool)).toBe('0002_refunds');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name='refunds'`)).rows[0].n).toBe(0);
    expect(await migrateDown(pool)).toBe('0001_init');
    expect((await pool.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name <> 'schema_migrations'`)).rows[0].n).toBe(0);
    expect(await migrateUp(pool)).toEqual(['0001_init', '0002_refunds', '0003_sync', '0004_printing', '0005_inventory', '0006_expenses', '0007_payroll', '0008_payroll_meals', '0009_split_merge', '0010_recipes', '0011_bluetooth_printers', '0012_printer_columns', '0013_cashflow_bank', '0014_non_cash_costs', '0015_consignment', '0016_expense_groups', '0017_cash_out_bank_import', '0018_expense_attachments', '0019_cash_approval_requests', '0020_refund_disposition', '0021_modifier_stock', '0022_costing', '0023_table_labels', '0024_store_name', '0025_printer_logo']);
    await seed(pool, cfg);
  });

  it('constraint expenses: laci wajib shift, nominal > 0, tolak/void wajib alasan', async () => {
    const store = (await pool.query('SELECT id FROM stores')).rows[0].id;
    const cat = (await pool.query('SELECT id FROM expense_categories LIMIT 1')).rows[0].id;
    const user = (await pool.query('SELECT id FROM users LIMIT 1')).rows[0].id;
    const ins = (over: Record<string, unknown>) => {
      const row = { id: randomUUID(), store_id: store, category_id: cat, expense_date: '2026-01-01', description: 'bensin', amount: 1000, source: 'OTHER', status: 'APPROVED', created_by: user, approved_by: user, ...over };
      const k = Object.keys(row);
      return pool.query(`INSERT INTO expenses(${k.join(',')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
    };
    await expect(ins({ source: 'CASH_DRAWER' })).rejects.toMatchObject({ code: '23514' });
    await expect(ins({ amount: 0 })).rejects.toMatchObject({ code: '23514' });
    await expect(ins({ status: 'REJECTED', approved_by: null })).rejects.toMatchObject({ code: '23514' });
    await expect(ins({ status: 'VOIDED' })).rejects.toMatchObject({ code: '23514' });
    await expect(ins({ status: 'APPROVED', approved_by: null })).rejects.toMatchObject({ code: '23514' });
    await ins({});
    await pool.query('DELETE FROM expenses');
  });

  it('constraint payroll: nominal tidak negatif, bonus butuh catatan, satu hari hadir aktif per karyawan, total pembayaran konsisten', async () => {
    const store = (await pool.query('SELECT id FROM stores')).rows[0].id;
    const user = (await pool.query('SELECT id FROM users LIMIT 1')).rows[0].id;
    const emp = (await pool.query(`INSERT INTO employees(store_id, full_name, daily_wage) VALUES ($1,'Uji',1000) RETURNING id`, [store])).rows[0].id;
    await expect(pool.query(`INSERT INTO employees(store_id, full_name, daily_wage) VALUES ($1,'Neg',-1)`, [store])).rejects.toMatchObject({ code: '23514' });
    const att = (over = '', id = randomUUID()) => pool.query(`INSERT INTO attendance_days(id, store_id, employee_id, work_date, wage, daily_bonus ${over ? ', daily_bonus_note' : ''}, recorded_by) VALUES ($1,$2,$3,'2026-01-01',1000, ${over ? '500, $5' : '0'}, $4)`, over ? [id, store, emp, user, over] : [id, store, emp, user]);
    await expect(pool.query(`INSERT INTO attendance_days(id, store_id, employee_id, work_date, wage, daily_bonus, recorded_by) VALUES ($1,$2,$3,'2026-01-02',1000,500,$4)`, [randomUUID(), store, emp, user])).rejects.toMatchObject({ code: '23514' });
    await att();
    await expect(att()).rejects.toMatchObject({ code: '23505' });
    await expect(pool.query(`INSERT INTO payroll_payouts(id, store_id, employee_id, paid_date, up_to_date, wage_total, meal_total, weekend_total, daily_bonus_total, extra_total, amount, source, paid_by)
      VALUES ($1,$2,$3,'2026-01-01','2026-01-01',1000,0,0,0,0,999,'OTHER',$4)`, [randomUUID(), store, emp, user])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`INSERT INTO payroll_payouts(id, store_id, employee_id, paid_date, up_to_date, wage_total, meal_total, weekend_total, daily_bonus_total, extra_total, amount, source, paid_by)
      VALUES ($1,$2,$3,'2026-01-01','2026-01-01',1000,0,0,0,0,1000,'CASH_DRAWER',$4)`, [randomUUID(), store, emp, user])).rejects.toMatchObject({ code: '23514' });
    // total harus menyertakan uang makan; jenis hari/jumlah makan dibatasi
    await expect(pool.query(`INSERT INTO payroll_payouts(id, store_id, employee_id, paid_date, up_to_date, wage_total, meal_total, weekend_total, daily_bonus_total, extra_total, amount, source, paid_by)
      VALUES ($1,$2,$3,'2026-01-01','2026-01-01',1000,200,0,0,0,1000,'OTHER',$4)`, [randomUUID(), store, emp, user])).rejects.toMatchObject({ code: '23514' });
    await pool.query(`INSERT INTO payroll_payouts(id, store_id, employee_id, paid_date, up_to_date, wage_total, meal_total, weekend_total, daily_bonus_total, extra_total, amount, source, paid_by)
      VALUES ($1,$2,$3,'2026-01-01','2026-01-01',1000,200,0,0,0,1200,'OTHER',$4)`, [randomUUID(), store, emp, user]);
    await expect(pool.query(`INSERT INTO attendance_days(id, store_id, employee_id, work_date, wage, day_type, recorded_by) VALUES ($1,$2,$3,'2026-01-03',1000,'QUARTER',$4)`, [randomUUID(), store, emp, user])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`INSERT INTO attendance_days(id, store_id, employee_id, work_date, wage, meal_count, recorded_by) VALUES ($1,$2,$3,'2026-01-03',1000,3,$4)`, [randomUUID(), store, emp, user])).rejects.toMatchObject({ code: '23514' });
    // bonus akhir pekan: satu per karyawan per hari
    const wk = (d: string) => pool.query(`INSERT INTO extra_job_bonuses(id, store_id, employee_id, work_date, description, amount, kind, recorded_by) VALUES ($1,$2,$3,$4,'Bonus',100,'WEEKEND',$5)`, [randomUUID(), store, emp, d, user]);
    await wk('2026-01-03'); await expect(wk('2026-01-03')).rejects.toMatchObject({ code: '23505' });
    await pool.query('DELETE FROM payroll_payouts'); await pool.query('DELETE FROM extra_job_bonuses'); await pool.query('DELETE FROM attendance_days'); await pool.query('DELETE FROM employees');
  });

  it('constraint printing: port/kertas tidak valid, stasiun hanya untuk dapur, cetak ulang wajib alasan', async () => {
    const store = (await pool.query('SELECT id FROM stores')).rows[0].id;
    const ins = (cols: string, vals: unknown[]) => pool.query(`INSERT INTO printers(store_id,${cols}) VALUES ($1,${vals.map((_, i) => `$${i + 2}`).join(',')})`, [store, ...vals]);
    await expect(ins('name,role,host,port', ['p1', 'RECEIPT', '192.168.1.5', 70000])).rejects.toMatchObject({ code: '23514' });
    await expect(ins('name,role,host,paper_width_mm', ['p2', 'RECEIPT', '192.168.1.5', 70])).rejects.toMatchObject({ code: '23514' });
    const st = (await pool.query('SELECT id FROM kitchen_stations LIMIT 1')).rows[0].id;
    await expect(ins('name,role,host,station_id', ['p3', 'RECEIPT', '192.168.1.5', st])).rejects.toMatchObject({ code: '23514' });
    await ins('name,role,host', ['ok', 'RECEIPT', '192.168.1.5']);
    const pr = (await pool.query(`SELECT id FROM printers WHERE name='ok'`)).rows[0].id;
    await expect(pool.query(`INSERT INTO print_jobs(store_id,printer_id,kind,content,is_reprint) VALUES ($1,$2,'RECEIPT','\\x00',true)`, [store, pr])).rejects.toMatchObject({ code: '23514' });
    await pool.query('DELETE FROM printers');
  });

  it('constraint: harga negatif, meja ganda, order aktif ganda, pembayaran tunai tidak konsisten ditolak', async () => {
    const store = (await pool.query('SELECT id FROM stores')).rows[0].id;
    const cat = (await pool.query('SELECT id FROM product_categories LIMIT 1')).rows[0].id;
    await expect(pool.query(`INSERT INTO products(store_id, category_id, name, price) VALUES ($1,$2,'X',-1)`, [store, cat])).rejects.toMatchObject({ code: '23514' });
    const area = (await pool.query('SELECT id FROM dining_areas LIMIT 1')).rows[0].id;
    await expect(pool.query(`INSERT INTO dining_tables(store_id, area_id, table_number, table_label) VALUES ($1,$2,1,'zz')`, [store, area])).rejects.toMatchObject({ code: '23505' });

    const user = (await pool.query(`SELECT id FROM users WHERE username='kasir'`)).rows[0].id;
    const table = (await pool.query('SELECT id FROM dining_tables WHERE table_number=1')).rows[0].id;
    const ins = (id: string) => pool.query(`INSERT INTO orders(id, store_id, order_no, table_id, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, store, id.slice(0, 6), table, user]);
    await ins('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    await expect(ins('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).rejects.toMatchObject({ code: '23505' });
    await expect(pool.query(
      `INSERT INTO payments(id, store_id, order_id, method, status, amount, tendered_amount, change_amount, created_by, verified_by, verified_at)
       VALUES (gen_random_uuid(), $1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'CASH','VERIFIED',100,100,50,$2,$2,now())`, [store, user])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`UPDATE orders SET refunded_amount = 5 WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`)).rejects.toMatchObject({ code: '23514' }); // refund > total
    await expect(pool.query(`UPDATE orders SET discount = 5 WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`)).rejects.toMatchObject({ code: '23514' });
  });
});

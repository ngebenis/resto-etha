import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
let mgr: Client;
let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => {
  await pool.query(`UPDATE users SET is_active=false WHERE username='hrtes'`); // user uji tidak boleh memengaruhi tes lain
  await app.close();
  await pool.end();
});
beforeEach(async () => {
  await resetState();
  mgr = await new Client(app).login('manager');
  kasir = await new Client(app).login('kasir');
});

// 2026-12-05 = Sabtu, 06 = Minggu, 07 = Senin, 08 = Selasa (semua di masa lalu terhadap jam sistem uji)
const SAT = '2026-12-05', SUN = '2026-12-06', MON = '2026-12-07', TUE = '2026-12-08';
const emp = async (name = 'Budi', wage = 100000, weekend = 25000) => (await mgr.post('/employees', { fullName: name, position: 'Pelayan', dailyWage: wage, weekendBonus: weekend })).body.data as { id: string };
const hadir = (employeeId: string, date: string, extra: object = {}) => mgr.post('/attendance', { id: randomUUID(), employeeId, date, ...extra });
const pay = (c: Client, employeeId: string, source = 'OTHER', extra: object = {}) => c.post('/payroll/payouts', { id: randomUUID(), employeeId, source, ...extra });

describe('izin data gaji', () => {
  it('kasir tidak bisa melihat atau mengubah karyawan/gaji; manager bisa', async () => {
    for (const p of ['/employees', '/attendance', '/extra-bonuses', '/payroll/due', '/payroll/payouts', '/reports/payroll']) expect((await kasir.get(p)).status).toBe(403);
    expect((await kasir.post('/employees', { fullName: 'X Y', dailyWage: 1 })).status).toBe(403);
    expect((await mgr.get('/employees')).status).toBe(200);
    const sup = await new Client(app).login('owner');
    expect((await sup.get('/employees')).status).toBe(200);
  });
});

describe('karyawan', () => {
  it('nominal tidak di-seed; nama unik tanpa membedakan huruf; validasi; perubahan upah diaudit', async () => {
    expect((await mgr.get('/employees')).body.data).toEqual([]);
    const e = await emp('Siti', 90000, 0);
    expect((await mgr.post('/employees', { fullName: ' siti ', dailyWage: 1 })).body.error.code).toBe('EMPLOYEE_EXISTS');
    expect((await mgr.post('/employees', { fullName: 'Andi', dailyWage: -1 })).status).toBe(400);
    expect((await mgr.post('/employees', { fullName: 'Andi', dailyWage: 1.5 })).status).toBe(400);
    expect((await mgr.patch(`/employees/${e.id}`, { dailyWage: 95000 })).body.data.dailyWage).toBe(95000);
    const a = (await pool.query(`SELECT metadata FROM audit_logs WHERE action='employee.updated'`)).rows[0].metadata;
    expect(a).toMatchObject({ dailyWage: 95000, previousWage: 90000 });
  });
});

describe('absensi, upah harian, bonus akhir pekan', () => {
  it('hari kerja hanya upah; Sabtu/Minggu + bonus akhir pekan; tidak ada lembur', async () => {
    const e = await emp('Budi', 100000, 25000);
    const mon = (await hadir(e.id, MON)).body.data;
    const sat = (await hadir(e.id, SAT)).body.data;
    const sun = (await hadir(e.id, SUN)).body.data;
    expect(mon).toMatchObject({ wage: 100000, weekendBonus: 0, total: 100000 });
    expect(sat).toMatchObject({ wage: 100000, weekendBonus: 25000, total: 125000 });
    expect(sun).toMatchObject({ weekendBonus: 25000, total: 125000 });
    const due = (await mgr.get('/payroll/due')).body.data;
    expect(due.total).toBe(350000);
    expect(due.rows[0]).toMatchObject({ days: 3, wage: 300000, weekend: 50000, dailyBonus: 0, extra: 0, total: 350000 });
  });

  it('snapshot: perubahan upah tidak mengubah hari yang sudah tercatat, hanya hari berikutnya', async () => {
    const e = await emp('Budi', 100000, 25000);
    await hadir(e.id, MON);
    await mgr.patch(`/employees/${e.id}`, { dailyWage: 120000 });
    await hadir(e.id, TUE);
    const rows = (await mgr.get(`/attendance?employeeId=${e.id}`)).body.data as { date: string; wage: number }[];
    expect(rows.find((r) => r.date === MON)!.wage).toBe(100000);
    expect(rows.find((r) => r.date === TUE)!.wage).toBe(120000);
  });

  it('bonus harian wajib catatan; satu hari hanya sekali; idempoten; tanggal masa depan/tidak valid/karyawan nonaktif ditolak', async () => {
    const e = await emp();
    expect((await hadir(e.id, MON, { dailyBonus: 20000 })).status).toBe(400);
    const id = randomUUID();
    const r1 = await mgr.post('/attendance', { id, employeeId: e.id, date: MON, dailyBonus: 20000, dailyBonusNote: 'Gantikan shift' });
    expect(r1.body.data).toMatchObject({ dailyBonus: 20000, total: 120000 });
    expect((await mgr.post('/attendance', { id, employeeId: e.id, date: MON, dailyBonus: 20000, dailyBonusNote: 'Gantikan shift' })).status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM attendance_days')).rows[0].n).toBe(1);
    expect((await hadir(e.id, MON)).body.error.code).toBe('ALREADY_RECORDED');
    expect((await hadir(e.id, '2999-01-01')).body.error.code).toBe('DATE_IN_FUTURE');
    expect((await hadir(e.id, '2026-02-30')).status).toBe(400);
    await mgr.patch(`/employees/${e.id}`, { isActive: false });
    expect((await hadir(e.id, TUE)).body.error.code).toBe('EMPLOYEE_INACTIVE');
  });

  it('ubah bonus harian & batalkan absensi (alasan wajib) hanya sebelum dibayar; setelah batal bisa dicatat ulang', async () => {
    const e = await emp();
    const a = (await hadir(e.id, MON)).body.data;
    expect((await mgr.patch(`/attendance/${a.id}`, { dailyBonus: 10000 })).status).toBe(400);
    expect((await mgr.patch(`/attendance/${a.id}`, { dailyBonus: 10000, dailyBonusNote: 'Rajin' })).body.data.total).toBe(110000);
    expect((await mgr.post(`/attendance/${a.id}/cancel`, {})).status).toBe(400);
    expect((await mgr.post(`/attendance/${a.id}/cancel`, { reason: 'salah orang' })).body.data.status).toBe('CANCELLED');
    expect((await mgr.get('/payroll/due')).body.data.total).toBe(0);
    expect((await hadir(e.id, MON)).status).toBe(200);
  });
});

describe('bonus pekerjaan ekstra', () => {
  it('dicatat per orang, tanggal & deskripsi; ikut dibayar; dapat dibatalkan sebelum dibayar', async () => {
    const e = await emp('Budi', 100000, 0);
    const x = { id: randomUUID(), employeeId: e.id, date: MON, description: 'Bersihkan gudang', amount: 30000 };
    expect((await mgr.post('/extra-bonuses', x)).body.data).toMatchObject({ amount: 30000, status: 'ACTIVE' });
    expect((await mgr.post('/extra-bonuses', x)).status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM extra_job_bonuses')).rows[0].n).toBe(1);
    expect((await mgr.post('/extra-bonuses', { ...x, id: randomUUID(), amount: 0 })).status).toBe(400);
    expect((await mgr.get('/payroll/due')).body.data.rows[0]).toMatchObject({ days: 0, extra: 30000, total: 30000 });
    expect((await mgr.post(`/extra-bonuses/${x.id}/cancel`, { reason: 'dobel' })).body.data.status).toBe('CANCELLED');
    expect((await mgr.get('/payroll/due')).body.data.total).toBe(0);
  });
});

describe('pembayaran harian', () => {
  it('melunasi semua item belum dibayar sampai tanggal; tidak bisa dibayar dua kali; kirim ulang idempoten', async () => {
    const e = await emp('Budi', 100000, 25000);
    await hadir(e.id, SAT); await hadir(e.id, MON, { dailyBonus: 10000, dailyBonusNote: 'Lembur kerja bagus' });
    await mgr.post('/extra-bonuses', { id: randomUUID(), employeeId: e.id, date: MON, description: 'Antar pesanan', amount: 5000 });
    await hadir(e.id, TUE);
    // hanya sampai Senin: Selasa belum
    const id = randomUUID();
    const r = await mgr.post('/payroll/payouts', { id, employeeId: e.id, source: 'OTHER', upTo: MON });
    expect(r.body.data).toMatchObject({ wageTotal: 200000, weekendTotal: 25000, dailyBonusTotal: 10000, extraTotal: 5000, amount: 240000, status: 'PAID' });
    expect((await mgr.post('/payroll/payouts', { id, employeeId: e.id, source: 'OTHER', upTo: MON })).status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM payroll_payouts')).rows[0].n).toBe(1);
    expect((await pay(mgr, e.id, 'OTHER', { upTo: MON })).body.error.code).toBe('NOTHING_TO_PAY');
    expect((await mgr.get('/payroll/due')).body.data.total).toBe(100000); // Selasa
    expect((await pay(mgr, e.id)).body.data.amount).toBe(100000);
    expect((await pay(mgr, e.id)).body.error.code).toBe('NOTHING_TO_PAY');
    // sudah dibayar: tidak bisa ubah/batalkan
    const att = (await mgr.get(`/attendance?employeeId=${e.id}`)).body.data[0];
    expect((await mgr.post(`/attendance/${att.id}/cancel`, { reason: 'salah' })).body.error.code).toBe('ALREADY_PAID');
    expect((await mgr.patch(`/attendance/${att.id}`, { dailyBonus: 1, dailyBonusNote: 'abc' })).body.error.code).toBe('ALREADY_PAID');
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='payroll.paid'`)).rows[0].n).toBe(2);
  });

  it('hanya payroll.pay yang bisa membayar; HR/Admin boleh mencatat tetapi tidak membayar', async () => {
    const e = await emp();
    await hadir(e.id, MON);
    expect((await pay(kasir, e.id)).status).toBe(403);
    const store = (await pool.query<{ id: string }>('SELECT id FROM stores LIMIT 1')).rows[0].id;
    const hash = (await pool.query<{ h: string }>(`SELECT password_hash h FROM users WHERE username='manager'`)).rows[0].h;
    const u = (await pool.query<{ id: string }>(`INSERT INTO users(store_id, username, full_name, password_hash) VALUES ($1,'hrtes','HR tes',$2) ON CONFLICT (store_id, username) DO UPDATE SET is_active=true RETURNING id`, [store, hash])).rows[0].id;
    await pool.query(`INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE code='HR_ADMIN' AND store_id=$2 ON CONFLICT DO NOTHING`, [u, store]);
    const hr = await new Client(app).login('hrtes');
    expect((await hr.get('/employees')).status).toBe(200);
    expect((await hr.post('/attendance', { id: randomUUID(), employeeId: e.id, date: TUE })).status).toBe(200);
    expect((await pay(hr, e.id)).status).toBe(403);
  });

  it('dari kas laci: wajib shift terbuka, mengurangi kas harapan dan selisih tutup shift, saldo tidak boleh minus', async () => {
    const e = await emp('Budi', 100000, 0);
    await hadir(e.id, MON); await hadir(e.id, TUE);
    expect((await pay(mgr, e.id, 'CASH_DRAWER')).body.error.code).toBe('NO_OPEN_SHIFT');
    const s = (await mgr.post('/cash-sessions/open', { openingCash: 150000 })).body.data;
    expect((await pay(mgr, e.id, 'CASH_DRAWER')).body.error.code).toBe('INSUFFICIENT_CASH'); // 200000 > 150000
    expect((await pay(mgr, e.id, 'CASH_DRAWER', { upTo: MON })).status).toBe(200); // 100000
    expect((await mgr.get('/cash-sessions/current')).body.data).toMatchObject({ cashPayroll: 100000, expectedCash: 50000 });
    const c = await mgr.post(`/cash-sessions/${s.id}/close`, { countedCash: 50000 });
    expect(c.body.data).toMatchObject({ expectedCash: 50000, difference: 0 });
  });

  it('void pembayaran: alasan wajib, item kembali belum dibayar, kas laci pulih; laci tidak bisa di-void setelah shift ditutup', async () => {
    const e = await emp('Budi', 100000, 0);
    await hadir(e.id, MON);
    const s = (await mgr.post('/cash-sessions/open', { openingCash: 200000 })).body.data;
    const p = (await pay(mgr, e.id, 'CASH_DRAWER')).body.data;
    expect((await mgr.post(`/payroll/payouts/${p.id}/void`, {})).status).toBe(400);
    expect((await kasir.post(`/payroll/payouts/${p.id}/void`, { reason: 'salah' })).status).toBe(403);
    expect((await mgr.post(`/payroll/payouts/${p.id}/void`, { reason: 'salah bayar' })).body.data.status).toBe('VOIDED');
    expect((await mgr.get('/cash-sessions/current')).body.data.expectedCash).toBe(200000);
    expect((await mgr.get('/payroll/due')).body.data.total).toBe(100000);
    const p2 = (await pay(mgr, e.id, 'CASH_DRAWER')).body.data;
    await mgr.post(`/cash-sessions/${s.id}/close`, { countedCash: 100000 });
    expect((await mgr.post(`/payroll/payouts/${p2.id}/void`, { reason: 'terlambat' })).body.error.code).toBe('SHIFT_CLOSED');
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='payroll.voided'`)).rows[0].n).toBe(1);
  });
});

describe('laporan penggajian', () => {
  it('cocok dengan SQL independen; dibayar vs belum dibayar; tidak ada lembur; kasir/supervisor tanpa hr.view ditolak', async () => {
    const b = await emp('Budi', 100000, 25000); const s = await emp('Siti', 80000, 0);
    await hadir(b.id, SAT); await hadir(b.id, MON); await hadir(s.id, SUN, { dailyBonus: 10000, dailyBonusNote: 'Jaga kasir' });
    await mgr.post('/extra-bonuses', { id: randomUUID(), employeeId: s.id, date: SUN, description: 'Belanja pasar', amount: 15000 });
    await pay(mgr, b.id, 'OTHER', { upTo: SAT });
    const r = (await mgr.get(`/reports/payroll?from=${SAT}&to=${TUE}`)).body.data;
    const budi = r.rows.find((x: { name: string }) => x.name === 'Budi'); const siti = r.rows.find((x: { name: string }) => x.name === 'Siti');
    expect(budi).toMatchObject({ days: 2, wage: 200000, weekend: 25000, total: 225000, paid: 125000, unpaid: 100000 });
    expect(siti).toMatchObject({ days: 1, wage: 80000, weekend: 0, dailyBonus: 10000, extra: 15000, total: 105000, paid: 0, unpaid: 105000 });
    expect(r.totals).toMatchObject({ total: 330000, paid: 125000, unpaid: 205000, days: 3 });
    const q = (await pool.query(`SELECT (SELECT COALESCE(sum(wage+weekend_bonus+daily_bonus),0) FROM attendance_days WHERE status='ACTIVE') + (SELECT COALESCE(sum(amount),0) FROM extra_job_bonuses WHERE status='ACTIVE') t`)).rows[0].t;
    expect(r.totals.total).toBe(Number(q));
    expect(Object.keys(budi).filter((k) => /overtime|lembur/i.test(k))).toEqual([]); // sesuai aturan: tidak ada uang lembur
    expect((await kasir.get(`/reports/payroll?from=${SAT}&to=${TUE}`)).status).toBe(403);
    // rentang lain tidak memuat data
    expect((await mgr.get('/reports/payroll?from=2020-01-01&to=2020-01-31')).body.data.rows).toEqual([]);
  });
});

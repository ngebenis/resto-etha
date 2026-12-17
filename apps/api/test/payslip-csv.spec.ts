import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ReportsService } from '../src/modules/reports/reports.module';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

const SAT = '2026-12-05', MON = '2026-12-07';
const emp = async (name: string) => (await mgr.post('/employees', { fullName: name, position: 'Pelayan', dailyWage: 100000, mealAllowance: 15000 })).body.data as { id: string };
const csv = (r: { body: { data: { dataBase64: string; contentType: string; filename: string } } }) => Buffer.from(r.body.data.dataBase64, 'base64').toString('utf8');

describe('slip gaji', () => {
  it('PDF per karyawan: izin hr.view, validasi, isi valid, tercatat di audit', async () => {
    const e = await emp('Budi');
    await mgr.post('/attendance', { id: randomUUID(), employeeId: e.id, date: MON });
    await mgr.post('/attendance', { id: randomUUID(), employeeId: e.id, date: SAT });
    await mgr.post('/weekend-bonuses', { date: SAT, items: [{ id: randomUUID(), employeeId: e.id, amount: 20000 }] });
    const q = `employeeId=${e.id}&from=2026-12-01&to=2026-12-31`;
    expect((await kasir.get(`/reports/payroll/slip?${q}`)).status).toBe(403);
    expect((await mgr.get('/reports/payroll/slip?from=2026-12-01&to=2026-12-31')).status).toBe(400);
    expect((await mgr.get(`/reports/payroll/slip?employeeId=${randomUUID()}&from=2026-12-01&to=2026-12-31`)).status).toBe(404);
    const r = await mgr.get(`/reports/payroll/slip?${q}`);
    expect(r.status).toBe(200);
    expect(r.body.data.filename).toBe('slip-gaji-budi-2026-12-01_2026-12-31.pdf');
    expect(Buffer.from(r.body.data.dataBase64, 'base64').subarray(0, 4).toString()).toBe('%PDF');
    expect((await pool.query(`SELECT 1 FROM audit_logs WHERE action='payslip.exported'`)).rowCount).toBe(1);
  });

  it('angka slip sama dengan laporan gaji (upah, makan, bonus, total, belum dibayar)', async () => {
    const e = await emp('Budi');
    await mgr.post('/attendance', { id: randomUUID(), employeeId: e.id, date: MON });
    await mgr.post('/attendance', { id: randomUUID(), employeeId: e.id, date: SAT, dayType: 'HALF' });
    await mgr.post('/weekend-bonuses', { date: SAT, items: [{ id: randomUUID(), employeeId: e.id, amount: 20000 }] });
    const range = { from: '2026-12-01', to: '2026-12-31' };
    const rep = (await mgr.get(`/reports/payroll?from=${range.from}&to=${range.to}`)).body.data.rows[0];
    const slip = await app.get(ReportsService).payslip((await pool.query('SELECT id FROM stores LIMIT 1')).rows[0].id, e.id, range);
    const v = Object.fromEntries(slip.summary.map((x: { label: string; value: number }) => [x.label, x.value]));
    expect(v).toMatchObject({ 'Hari kerja': 2, 'Setengah hari (upah penuh)': 1, 'Upah harian': rep.wage, 'Uang makan': rep.meal, 'Bonus Sabtu/Minggu': rep.weekend, TOTAL: rep.total, 'Belum dibayar': rep.unpaid, 'Sudah dibayar': rep.paid });
    expect(rep.total).toBe(200000 + 45000 + 20000);
    expect(slip.days).toHaveLength(2);
    expect(slip.extras).toHaveLength(1);
  });
});

describe('ekspor CSV', () => {
  it('BOM UTF-8, angka mentah, bagian laporan, izin; payroll butuh hr.view; jenis tak dikenal 404', async () => {
    const e = await emp('Budi');
    await mgr.post('/attendance', { id: randomUUID(), employeeId: e.id, date: MON });
    const r = await mgr.get('/reports/expenses/csv?from=2026-12-01&to=2026-12-31');
    expect(r.status).toBe(200);
    expect(r.body.data.contentType).toContain('text/csv');
    expect(r.body.data.filename).toBe('laporan-expenses-2026-12-01_2026-12-31.csv');
    const text = csv(r);
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('Laporan Pengeluaran');
    expect(text).toContain('Ringkasan per kelompok');
    expect((await kasir.get('/reports/expenses/csv')).status).toBe(403);
    expect((await mgr.get('/reports/payroll/csv?from=2026-12-01&to=2026-12-31')).status).toBe(200);
    expect((await kasir.get('/reports/payroll/csv')).status).toBe(403);
    expect((await mgr.get('/reports/tidakada/csv')).status).toBe(404);
  });

  it('sel teks yang diawali = + - @ diberi tanda petik (cegah injeksi rumus); koma dan kutip di-escape', async () => {
    await emp('=HYPERLINK("http://x","klik")');
    await mgr.post('/employees', { fullName: 'Siti, S.', position: '+cmd', dailyWage: 90000, mealAllowance: 0 });
    const eIds = (await pool.query('SELECT id, full_name FROM employees')).rows as { id: string; full_name: string }[];
    for (const x of eIds) await mgr.post('/attendance', { id: randomUUID(), employeeId: x.id, date: MON });
    const text = csv(await mgr.get('/reports/payroll/csv?from=2026-12-01&to=2026-12-31'));
    expect(text).toContain(`"'=HYPERLINK(""http://x"",""klik"")"`);
    expect(text).toContain('"Siti, S."');
  });
});

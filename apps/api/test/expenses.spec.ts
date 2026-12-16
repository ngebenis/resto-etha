import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
let kasir: Client;
let mgr: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  kasir = await new Client(app).login('kasir');
  mgr = await new Client(app).login('manager');
});

const cat = async (name = 'BBM') => (await pool.query<{ id: string }>('SELECT id FROM expense_categories WHERE name=$1', [name])).rows[0].id;
const body = async (over: object = {}) => ({ id: randomUUID(), categoryId: await cat(), description: 'Bensin genset', amount: 20000, source: 'CASH_DRAWER', ...over });
const shift = async (c: Client, openingCash = 100000) => (await c.post('/cash-sessions/open', { openingCash })).body.data;

describe('pengeluaran', () => {
  it('kategori contoh tersedia dan berlabel contoh; kasir tidak bisa mengelola kategori', async () => {
    const r = await kasir.get('/expenses/categories');
    expect(r.status).toBe(200);
    expect(r.body.data.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['BBM', 'Live music']));
    const byName = (n: string) => r.body.data.find((c: { name: string }) => c.name === n);
    expect(byName('BBM').isSample).toBe(true);
    expect(byName('Gaji satpam').isSample).toBe(false); // kategori nyata dari owner
    expect((await kasir.post('/expenses/categories', { name: 'Parkir' })).status).toBe(403);
    expect((await mgr.post('/expenses/categories', { name: 'Parkir' })).status).toBe(200);
    expect((await mgr.post('/expenses/categories', { name: 'parkir' })).status).toBe(409);
  });

  it('pengeluaran laci wajib shift terbuka; mengurangi kas harapan shift; idempoten', async () => {
    expect((await kasir.post('/expenses', await body())).body.error.code).toBe('NO_OPEN_SHIFT');
    await shift(kasir);
    const b = await body();
    const r1 = await kasir.post('/expenses', b);
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ status: 'APPROVED', amount: 20000, source: 'CASH_DRAWER' });
    const r2 = await kasir.post('/expenses', b);
    expect(r2.status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM expenses')).rows[0].n).toBe(1);
    expect((await kasir.get('/cash-sessions/current')).body.data).toMatchObject({ cashExpenses: 20000, expectedCash: 80000 });
    const a = (await pool.query(`SELECT metadata FROM audit_logs WHERE action='expense.created'`)).rows;
    expect(a).toHaveLength(1);
  });

  it('tutup shift: selisih dihitung setelah pengeluaran laci', async () => {
    const s = await shift(kasir);
    await kasir.post('/expenses', await body({ amount: 30000 }));
    const c = await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 70000 });
    expect(c.body.data).toMatchObject({ expectedCash: 70000, difference: 0 });
  });

  it('uang di laci tidak cukup ditolak', async () => {
    await shift(kasir, 10000);
    const r = await kasir.post('/expenses', await body({ amount: 10001 }));
    expect(r.body.error.code).toBe('INSUFFICIENT_CASH');
    expect((await pool.query('SELECT count(*)::int n FROM expenses')).rows[0].n).toBe(0);
  });

  it('sumber lain tidak butuh shift, tidak memengaruhi kas; tanggal masa depan ditolak; validasi input', async () => {
    const r = await kasir.post('/expenses', await body({ source: 'OTHER', date: '2020-01-15' }));
    expect(r.status).toBe(200);
    expect(r.body.data.date).toBe('2020-01-15');
    expect((await kasir.post('/expenses', await body({ source: 'OTHER', date: '2999-01-01' }))).body.error.code).toBe('DATE_IN_FUTURE');
    expect((await kasir.post('/expenses', await body({ source: 'OTHER', date: '2020-02-30' }))).status).toBe(400);
    expect((await kasir.get('/expenses?from=2020-02-30')).status).toBe(200); // filter tidak valid diabaikan, bukan 500
    expect((await kasir.post('/expenses', await body({ source: 'OTHER', amount: 0 }))).status).toBe(400);
    expect((await kasir.post('/expenses', await body({ source: 'OTHER', description: 'a' }))).status).toBe(400);
    expect((await kasir.post('/expenses', await body({ source: 'XX' }))).status).toBe(400);
    expect((await kasir.post('/expenses', await body({ source: 'OTHER', categoryId: randomUUID() }))).status).toBeGreaterThanOrEqual(400);
  });

  it('batas persetujuan: di atas batas oleh kasir menunggu; pending tidak mengurangi kas; approver menyetujui', async () => {
    expect((await kasir.put('/expenses/settings', { approvalLimit: 50000 })).status).toBe(403);
    expect((await mgr.put('/expenses/settings', { approvalLimit: 50000 })).status).toBe(200);
    expect((await kasir.get('/expenses/settings')).body.data.approvalLimit).toBe(50000);
    await shift(kasir);
    const ok = await kasir.post('/expenses', await body({ amount: 50000 }));
    expect(ok.body.data.status).toBe('APPROVED');
    const big = await body({ amount: 40000 });
    const pend = await kasir.post('/expenses', await body({ amount: 50001, id: big.id }));
    expect(pend.body.data.status).toBe('PENDING_APPROVAL');
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(50000);
    expect((await kasir.post(`/expenses/${big.id}/approve`)).status).toBe(403);
    // saldo 50000 < 50001 => persetujuan dicek ulang terhadap kas
    expect((await mgr.post(`/expenses/${big.id}/approve`)).body.error.code).toBe('INSUFFICIENT_CASH');
    const small = await kasir.post('/expenses', await body({ amount: 50001, source: 'OTHER' }));
    expect(small.body.data.status).toBe('PENDING_APPROVAL');
    const ap = await mgr.post(`/expenses/${small.body.data.id}/approve`);
    expect(ap.body.data.status).toBe('APPROVED');
    expect((await mgr.post(`/expenses/${small.body.data.id}/approve`)).body.data.status).toBe('APPROVED'); // kirim ulang aman
    expect((await mgr.post(`/expenses/${big.id}/approve`)).status).toBeGreaterThanOrEqual(400);
    const rj = await mgr.post(`/expenses/${big.id}/reject`, { reason: 'tidak ada nota' });
    expect(rj.body.data.status).toBe('REJECTED');
    expect((await mgr.post(`/expenses/${big.id}/reject`, {})).status).toBe(400);
  });

  it('void: butuh alasan & izin; pengeluaran laci tidak bisa di-void setelah shift ditutup', async () => {
    const s = await shift(kasir);
    const e = await kasir.post('/expenses', await body({ amount: 10000 }));
    const id = e.body.data.id;
    expect((await kasir.post(`/expenses/${id}/void`, { reason: 'salah input' })).status).toBe(403);
    expect((await mgr.post(`/expenses/${id}/void`, {})).status).toBe(400);
    expect((await mgr.post(`/expenses/${id}/void`, { reason: 'salah input' })).body.data.status).toBe('VOIDED');
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(100000);
    const e2 = await kasir.post('/expenses', await body({ amount: 10000 }));
    await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 90000 });
    expect((await mgr.post(`/expenses/${e2.body.data.id}/void`, { reason: 'salah' })).body.error.code).toBe('SHIFT_CLOSED');
    expect((await pool.query('SELECT count(*)::int n FROM audit_logs WHERE action IN (\'expense.voided\')')).rows[0].n).toBe(1);
  });

  it('daftar dengan filter status/tanggal', async () => {
    await kasir.post('/expenses', await body({ source: 'OTHER', date: '2020-01-15' }));
    await kasir.post('/expenses', await body({ source: 'OTHER', date: '2020-02-15' }));
    const r = await kasir.get('/expenses?from=2020-02-01&to=2020-02-28');
    expect(r.body.data).toHaveLength(1);
    expect((await kasir.get('/expenses?status=PENDING_APPROVAL')).body.data).toHaveLength(0);
  });

  it('laporan memiliki ringkasan 3 kelompok: bahan makanan (pembelian + tunai), kas kecil, lain-lain', async () => {
    const cats = (await mgr.get('/expenses/categories')).body.data as { id: string; name: string; group: string }[];
    const byName = (n: string) => cats.find((c) => c.name === n)!;
    expect(byName('Belanja bahan makanan (tunai)').group).toBe('FOOD');
    expect(byName('Es batu').group).toBe('PETTY_CASH');
    expect(byName('Arang').group).toBe('PETTY_CASH');
    await mgr.post('/expenses', { id: randomUUID(), categoryId: byName('Belanja bahan makanan (tunai)').id, description: 'Udang pasar', amount: 300_000, source: 'OTHER' });
    await mgr.post('/expenses', { id: randomUUID(), categoryId: byName('Es batu').id, description: 'Es balok', amount: 40_000, source: 'OTHER' });
    await mgr.post('/non-cash-costs', { id: randomUUID(), kind: 'EMPLOYEE_MEAL', description: 'Makan malam', amount: 100_000 });
    const rep = (await mgr.get('/reports/expenses')).body.data;
    expect(rep.groups.map((g: { code: string; amount: number }) => [g.code, g.amount])).toEqual([['FOOD', 300_000], ['PETTY_CASH', 40_000], ['OTHER', 100_000]]);
    expect(rep.groupsTotal).toBe(440_000);
    expect(rep.rows[0]).toMatchObject({ group: 'FOOD', category: 'Belanja bahan makanan (tunai)' });
    const cat = (await mgr.post('/expenses/categories', { name: 'Kerupuk bahan', group: 'FOOD' })).body.data;
    expect(cat.group).toBe('FOOD');
    expect((await mgr.get('/reports/expenses/xlsx')).status).toBe(200);
    expect((await mgr.get('/reports/expenses/pdf')).status).toBe(200);
  });

  it('ubah nama kategori ke nama yang sudah ada ditolak (409), ubah kelompok berhasil', async () => {
    const cats = (await mgr.get('/expenses/categories')).body.data as { id: string; name: string }[];
    const arang = cats.find((c) => c.name === 'Arang')!;
    const r = await mgr.patch(`/expenses/categories/${arang.id}`, { name: 'es batu' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CATEGORY_EXISTS');
    expect((await mgr.patch(`/expenses/categories/${arang.id}`, { group: 'FOOD' })).body.data.group).toBe('FOOD');
  });
});

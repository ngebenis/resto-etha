import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
let mgr: Client; let kasir: Client; let dapur: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); dapur = await new Client(app).login('dapur'); });

const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
async function bank(opening = 1_000_000) { return (await mgr.post('/bank/accounts', { name: 'BCA Operasional', bankName: 'BCA', accountHint: '1234', openingBalance: opening, openingDate: today() })).body.data; }
async function shift(opening = 200_000) { await kasir.post('/cash-sessions/open', { openingCash: opening }); return (await kasir.get('/cash-sessions/current')).body.data; }
const audit = async (a: string) => (await pool.query('SELECT 1 FROM audit_logs WHERE action=$1', [a])).rowCount;

describe('rekening bank', () => {
  it('izin: tanpa izin 403; manager buat rekening; saldo buku = saldo awal; nama unik; tanggal masa depan ditolak', async () => {
    expect((await dapur.get('/bank/accounts')).status).toBe(403);
    const acc = await bank();
    expect(acc).toMatchObject({ name: 'BCA Operasional', openingBalance: 1_000_000, bookBalance: 1_000_000, isActive: true });
    expect((await mgr.post('/bank/accounts', { name: 'bca operasional', openingBalance: 0, openingDate: today() })).body.error.code).toBe('ACCOUNT_NAME_EXISTS');
    expect((await mgr.post('/bank/accounts', { name: 'X1', openingBalance: 0, openingDate: '2999-01-01' })).body.error.code).toBe('DATE_IN_FUTURE');
    expect(await audit('bank.account.created')).toBe(1);
  });

  it('mutasi memengaruhi saldo buku; idempoten; tidak sebelum saldo awal; ATM tak bisa dibuat langsung; void', async () => {
    const acc = await bank();
    const id = randomUUID();
    const body = { id, bankAccountId: acc.id, date: today(), kind: 'QRIS_SETTLEMENT', amount: 300_000, description: 'Settlement QRIS' };
    expect((await mgr.post('/bank/entries', body)).body.data).toMatchObject({ direction: 'IN', status: 'POSTED' });
    await mgr.post('/bank/entries', body); // kirim ulang
    expect((await mgr.post('/bank/entries', { ...body, id: randomUUID(), kind: 'BANK_FEE', amount: 6_500, description: 'Biaya admin' })).status).toBe(200);
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_000_000 + 300_000 - 6_500);
    expect((await pool.query('SELECT count(*)::int n FROM bank_entries')).rows[0].n).toBe(2);
    expect((await mgr.post('/bank/entries', { ...body, id: randomUUID(), kind: 'ATM_WITHDRAWAL' })).status).toBe(400);
    expect((await mgr.post('/bank/entries', { ...body, id: randomUUID(), date: '2000-01-01' })).body.error.code).toBe('DATE_BEFORE_OPENING');
    expect((await mgr.post(`/bank/entries/${id}/void`, { reason: 'salah input' })).body.data.status).toBe('VOIDED');
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_000_000 - 6_500);
  });

  it('rekonsiliasi: cocok -> selisih 0; beda wajib catatan; riwayat tersimpan', async () => {
    const acc = await bank();
    await mgr.post('/bank/entries', { id: randomUUID(), bankAccountId: acc.id, date: today(), kind: 'QRIS_SETTLEMENT', amount: 500_000, description: 'QRIS' });
    const ok = await mgr.post(`/bank/accounts/${acc.id}/reconcile`, { statementDate: today(), statementBalance: 1_500_000 });
    expect(ok.body.data).toMatchObject({ bookBalance: 1_500_000, difference: 0, balanced: true });
    const bad = await mgr.post(`/bank/accounts/${acc.id}/reconcile`, { statementDate: today(), statementBalance: 1_493_500 });
    expect(bad.status).toBe(400); expect(bad.body.error.code).toBe('DIFFERENCE_NOTE_REQUIRED');
    const bad2 = await mgr.post(`/bank/accounts/${acc.id}/reconcile`, { statementDate: today(), statementBalance: 1_493_500, note: 'biaya admin belum dicatat' });
    expect(bad2.body.data).toMatchObject({ difference: -6_500, balanced: false });
    const hist = (await mgr.get(`/bank/accounts/${acc.id}/reconciliations`)).body.data;
    expect(hist).toHaveLength(2);
    expect((await mgr.get('/bank/accounts')).body.data[0].lastReconciliation).toMatchObject({ difference: -6_500 });
  });
});

describe('cash-in laci', () => {
  it('tarik ATM: kurangi rekening, tambah kas laci, satu transaksi; tanpa izin 403', async () => {
    const acc = await bank();
    const s = await shift(200_000);
    const body = { id: randomUUID(), cashSessionId: s.id, kind: 'ATM_WITHDRAWAL', amount: 1_000_000, description: 'Untuk gaji karyawan', bankAccountId: acc.id };
    expect((await dapur.post('/cash/movements', body)).status).toBe(403);
    const r = await mgr.post('/cash/movements', body);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ kind: 'ATM_WITHDRAWAL', amount: 1_000_000, status: 'POSTED', bankAccountName: 'BCA Operasional' });
    await mgr.post('/cash/movements', body); // kirim ulang tidak menggandakan
    expect((await pool.query('SELECT count(*)::int n FROM cash_movements')).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM bank_entries WHERE kind='ATM_WITHDRAWAL'`)).rows[0].n).toBe(1);
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(0);
    const cur = (await kasir.get('/cash-sessions/current')).body.data;
    expect(cur).toMatchObject({ cashIn: 1_000_000, expectedCash: 1_200_000 });
    expect(await audit('cash.movement.created')).toBe(1);
  });

  it('validasi: ATM wajib rekening; modal tidak boleh pakai rekening; shift tertutup ditolak', async () => {
    await bank();
    const s = await shift();
    const base = { cashSessionId: s.id, amount: 50_000, description: 'Tambah receh' };
    expect((await mgr.post('/cash/movements', { ...base, id: randomUUID(), kind: 'ATM_WITHDRAWAL' })).body.error.code).toBe('BANK_ACCOUNT_REQUIRED');
    const acc = (await mgr.get('/bank/accounts')).body.data[0];
    expect((await mgr.post('/cash/movements', { ...base, id: randomUUID(), kind: 'OWNER_CAPITAL', bankAccountId: acc.id })).status).toBe(400);
    expect((await mgr.post('/cash/movements', { ...base, id: randomUUID(), kind: 'OWNER_CAPITAL' })).status).toBe(200);
    await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 250_000 });
    expect((await mgr.post('/cash/movements', { ...base, id: randomUUID(), kind: 'OWNER_CAPITAL' })).body.error.code).toBe('SHIFT_CLOSED');
  });

  it('cash-in dipakai membayar gaji/pengeluaran laci dan ikut hitungan tutup shift', async () => {
    const s = await shift(100_000);
    const cat = (await mgr.get('/expenses/categories')).body.data[0];
    const exp = { id: randomUUID(), categoryId: cat.id, description: 'Belanja sayur', amount: 150_000, source: 'CASH_DRAWER' };
    expect((await kasir.post('/expenses', exp)).body.error.code).toBe('INSUFFICIENT_CASH');
    await mgr.post('/cash/movements', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_CAPITAL', amount: 100_000, description: 'Modal tambahan' });
    expect((await kasir.post('/expenses', exp)).status).toBe(200);
    const close = await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 50_000 });
    expect(close.body.data).toMatchObject({ expectedCash: 50_000, difference: 0 });
  });

  it('void cash-in: membatalkan juga mutasi bank; ditolak bila kas laci jadi negatif; mutasi ATM tak bisa di-void langsung', async () => {
    const acc = await bank();
    const s = await shift(0);
    const id = randomUUID();
    await mgr.post('/cash/movements', { id, cashSessionId: s.id, kind: 'ATM_WITHDRAWAL', amount: 500_000, description: 'Tarik', bankAccountId: acc.id });
    const entry = (await mgr.get('/bank/entries')).body.data[0];
    expect((await mgr.post(`/bank/entries/${entry.id}/void`, { reason: 'coba batalkan' })).body.error.code).toBe('USE_CASH_MOVEMENT');
    const cat = (await mgr.get('/expenses/categories')).body.data[0];
    const eid = randomUUID();
    await kasir.post('/expenses', { id: eid, categoryId: cat.id, description: 'Belanja', amount: 400_000, source: 'CASH_DRAWER' });
    expect((await mgr.post(`/cash/movements/${id}/void`, { reason: 'salah jumlah' })).body.error.code).toBe('INSUFFICIENT_CASH');
    await mgr.post(`/expenses/${eid}/void`, { reason: 'batal' });
    const v = await mgr.post(`/cash/movements/${id}/void`, { reason: 'salah jumlah' });
    expect(v.body.data.status).toBe('VOIDED');
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_000_000);
    expect((await kasir.get('/cash-sessions/current')).body.data.cashIn).toBe(0);
    expect(await audit('cash.movement.voided')).toBe(1);
  });
});

describe('laporan arus kas dan rekening', () => {
  it('arus kas laci direkonsiliasi ke shift; rekening menampilkan saldo, QRIS dan ATM', async () => {
    const acc = await bank(2_000_000);
    const s = await shift(100_000);
    await mgr.post('/cash/movements', { id: randomUUID(), cashSessionId: s.id, kind: 'ATM_WITHDRAWAL', amount: 700_000, description: 'Untuk gaji', bankAccountId: acc.id });
    await mgr.post('/cash/movements', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_CAPITAL', amount: 50_000, description: 'Receh' });
    await mgr.post('/bank/entries', { id: randomUUID(), bankAccountId: acc.id, date: today(), kind: 'QRIS_SETTLEMENT', amount: 120_000, description: 'QRIS kemarin' });
    await mgr.post('/bank/entries', { id: randomUUID(), bankAccountId: acc.id, date: today(), kind: 'BANK_FEE', amount: 6_500, description: 'Admin' });
    const cat = (await mgr.get('/expenses/categories')).body.data[0];
    await kasir.post('/expenses', { id: randomUUID(), categoryId: cat.id, description: 'Belanja sayur', amount: 250_000, source: 'CASH_DRAWER' });
    await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 600_000 });

    const cf = (await mgr.get('/reports/cashflow')).body.data;
    expect(cf.totals).toMatchObject({ shifts: 1, opening: 100_000, cashIn: 750_000, expenses: 250_000, expected: 600_000, counted: 600_000, difference: 0 });
    expect(cf.summary.find((x: { label: string }) => x.label === 'Cash-in: Tarik tunai ATM').amount).toBe(700_000);
    expect(cf.movements).toHaveLength(2);
    const sh = (await mgr.get('/reports/shifts')).body.data;
    expect(sh.rows[0].cashIn).toBe(750_000);

    const bk = (await mgr.get('/reports/bank')).body.data;
    expect(bk.rows[0]).toMatchObject({ opening: 2_000_000, qris: 120_000, atm: 700_000, fee: 6_500, closing: 2_000_000 + 120_000 - 700_000 - 6_500 });
    expect(bk.atmCheck[2].amount).toBe(0);
    expect((await dapur.get('/reports/bank')).status).toBe(403);
    for (const t of ['cashflow', 'bank']) {
      for (const f of ['pdf', 'xlsx']) expect((await mgr.get(`/reports/${t}/${f}`)).status).toBe(200);
    }
    expect((await dapur.get('/reports/bank/pdf')).status).toBe(403);
  });
});

describe('kategori pengeluaran cash', () => {
  it('kategori dari owner tersedia (bukan contoh) dan bisa dipakai dari laci; gaji karyawan lewat modul gaji', async () => {
    const cats = (await mgr.get('/expenses/categories')).body.data as { id: string; name: string; isSample: boolean }[];
    for (const n of ['Biaya charity/sumbangan', 'Pengamen & peminta-minta', 'Iuran keamanan (preman)', 'Gaji musik', 'Gaji tukang parkir', 'Gaji satpam']) {
      expect(cats.find((c) => c.name === n)).toMatchObject({ isSample: false });
    }
    expect(cats.some((c) => c.name === 'Gaji karyawan')).toBe(false);
    await shift(300_000);
    const parkir = cats.find((c) => c.name === 'Gaji tukang parkir')!;
    expect((await kasir.post('/expenses', { id: randomUUID(), categoryId: parkir.id, description: 'Gaji parkir malam', amount: 100_000, source: 'CASH_DRAWER' })).status).toBe(200);
  });
});

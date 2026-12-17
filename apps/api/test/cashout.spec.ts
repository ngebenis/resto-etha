import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await pool.query('UPDATE stores SET cash_approval_limit=NULL'); await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); await pool.query('UPDATE stores SET cash_approval_limit=NULL'); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
async function bank() { return (await mgr.post('/bank/accounts', { name: 'BCA Operasional', openingBalance: 1_000_000, openingDate: today() })).body.data; }
async function shift(opening = 500_000) { await kasir.post('/cash-sessions/open', { openingCash: opening }); return (await kasir.get('/cash-sessions/current')).body.data; }

describe('uang keluar laci', () => {
  it('setor tunai: kurangi laci, tambah rekening dalam satu transaksi; batal mengembalikan keduanya', async () => {
    const acc = await bank(); const s = await shift(500_000);
    const body = { id: randomUUID(), cashSessionId: s.id, kind: 'BANK_DEPOSIT', amount: 300_000, description: 'Setor omzet', bankAccountId: acc.id };
    const r = await kasir.post('/cash/outs', body);
    expect(r.status).toBe(200);
    await kasir.post('/cash/outs', body); // idempoten
    expect((await pool.query('SELECT count(*)::int n FROM cash_outs')).rows[0].n).toBe(1);
    expect((await kasir.get('/cash-sessions/current')).body.data).toMatchObject({ cashOut: 300_000, expectedCash: 200_000 });
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_300_000);
    // bank_entry tidak boleh dibatalkan langsung
    const bankEntry = (await pool.query(`SELECT id FROM bank_entries WHERE kind='CASH_DEPOSIT'`)).rows[0].id;
    expect((await mgr.post(`/bank/entries/${bankEntry}/void`, { reason: 'salah input' })).body.error.code).toBe('USE_CASH_OUT');
    expect((await kasir.post(`/cash/outs/${body.id}/void`, { reason: 'salah input' })).body.data.status).toBe('VOIDED');
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(500_000);
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_000_000);
  });

  it('penarikan owner dari laci: tidak boleh melebihi kas; butuh rekening hanya untuk setor', async () => {
    const acc = await bank(); const s = await shift(100_000);
    expect((await kasir.post('/cash/outs', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount: 200_000, description: 'Owner ambil uang' })).body.error.code).toBe('INSUFFICIENT_CASH');
    expect((await kasir.post('/cash/outs', { id: randomUUID(), cashSessionId: s.id, kind: 'BANK_DEPOSIT', amount: 10_000, description: 'Setor' })).body.error.code).toBe('BANK_ACCOUNT_REQUIRED');
    expect((await kasir.post('/cash/outs', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount: 10_000, description: 'Ambil', bankAccountId: acc.id })).status).toBe(400);
    expect((await kasir.post('/cash/outs', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount: 60_000, description: 'Owner ambil uang' })).status).toBe(200);
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(40_000);
  });

  it('shift ditutup: tidak bisa mencatat atau membatalkan; laporan shift dan arus kas memuat uang keluar', async () => {
    const acc = await bank(); const s = await shift(500_000);
    const o = { id: randomUUID(), cashSessionId: s.id, kind: 'BANK_DEPOSIT', amount: 200_000, description: 'Setor omzet', bankAccountId: acc.id };
    await kasir.post('/cash/outs', o);
    await kasir.post('/cash/outs', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount: 50_000, description: 'Owner ambil uang' });
    await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 250_000 });
    expect((await kasir.post(`/cash/outs/${o.id}/void`, { reason: 'salah input' })).body.error.code).toBe('SHIFT_CLOSED');
    expect((await kasir.post('/cash/outs', { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount: 1_000, description: 'Terlambat' })).body.error.code).toBe('SHIFT_CLOSED');
    const cf = (await mgr.get('/reports/cashflow')).body.data;
    expect(cf.totals).toMatchObject({ cashOut: 250_000, expected: 250_000, difference: 0 });
    expect(cf.summary.map((x: { label: string }) => x.label)).toEqual(expect.arrayContaining(['Uang keluar laci: Setor ke rekening', 'Uang keluar laci: Penarikan owner']));
    expect((await mgr.get('/reports/shifts')).body.data.rows[0].cashOut).toBe(250_000);
    const bk = (await mgr.get('/reports/bank')).body.data;
    expect(bk.depositCheck[2].amount).toBe(0);
    expect((await mgr.get('/reports/shifts/xlsx')).status).toBe(200);
  });

  it('batas nominal: di atas batas oleh user tanpa cash.approve masuk antrean; tanpa batas default', async () => {
    const acc = await bank(); const s = await shift(500_000);
    expect((await kasir.post('/cash/settings', { limit: 100_000 })).status).toBe(403);
    expect((await mgr.post('/cash/settings', { limit: 100_000 })).body.data.limit).toBe(100_000);
    expect((await kasir.get('/cash/settings')).body.data.limit).toBe(100_000);
    const out = (amount: number) => ({ id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount, description: 'Owner ambil uang' });
    expect((await kasir.post('/cash/outs', out(150_000))).body.data.status).toBe('PENDING_APPROVAL');
    expect((await kasir.post('/cash/outs', out(100_000))).status).toBe(200);
    const atm = (amount: number) => ({ id: randomUUID(), cashSessionId: s.id, kind: 'ATM_WITHDRAWAL', amount, description: 'Untuk gaji', bankAccountId: acc.id });
    expect((await kasir.post('/cash/movements', atm(500_000))).body.data.status).toBe('PENDING_APPROVAL');
    expect((await mgr.post('/cash/movements', atm(500_000))).status).toBe(200);
    expect((await mgr.post('/cash/settings', { limit: null })).body.data.limit).toBeNull();
    expect((await kasir.post('/cash/movements', atm(200_000))).status).toBe(200);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action IN ('cash.limit_changed','cash.out.created')`)).rows[0].n).toBe(3);
  });

  it('penarikan owner dari rekening tercatat sebagai mutasi keluar', async () => {
    const acc = await bank();
    const e = await mgr.post('/bank/entries', { id: randomUUID(), bankAccountId: acc.id, date: today(), kind: 'OWNER_WITHDRAWAL', amount: 250_000, description: 'Owner tarik dari rekening' });
    expect(e.body.data).toMatchObject({ kind: 'OWNER_WITHDRAWAL', direction: 'OUT' });
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(750_000);
  });

  it('antrean persetujuan: tidak memengaruhi kas sampai disetujui; dicatat atas nama pemohon; idempoten; tolak wajib alasan', async () => {
    const acc = await bank(); const s = await shift(500_000);
    await mgr.post('/cash/settings', { limit: 100_000 });
    const req = { id: randomUUID(), cashSessionId: s.id, kind: 'BANK_DEPOSIT', amount: 300_000, description: 'Setor besar', bankAccountId: acc.id };
    expect((await kasir.post('/cash/outs', req)).body.data.status).toBe('PENDING_APPROVAL');
    await kasir.post('/cash/outs', req); // kirim ulang
    expect((await pool.query('SELECT count(*)::int n FROM cash_approval_requests')).rows[0].n).toBe(1);
    expect((await pool.query('SELECT count(*)::int n FROM cash_outs')).rows[0].n).toBe(0);
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(500_000);
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_000_000);
    expect((await kasir.get('/cash/approvals?status=PENDING_APPROVAL')).body.data).toHaveLength(1);
    expect((await kasir.post(`/cash/approvals/${req.id}/approve`)).status).toBe(403);
    const ok = await mgr.post(`/cash/approvals/${req.id}/approve`);
    expect(ok.body.data.status).toBe('APPROVED');
    await mgr.post(`/cash/approvals/${req.id}/approve`); // idempoten
    expect((await pool.query('SELECT count(*)::int n FROM cash_outs')).rows[0].n).toBe(1);
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(200_000);
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_300_000);
    const by = (await pool.query(`SELECT u.username FROM cash_outs o JOIN users u ON u.id=o.created_by`)).rows[0].username;
    expect(by).toBe('kasir');
    const req2 = { ...req, id: randomUUID(), kind: 'OWNER_WITHDRAWAL', amount: 150_000, bankAccountId: undefined };
    await kasir.post('/cash/outs', req2);
    expect((await mgr.post(`/cash/approvals/${req2.id}/reject`, { reason: 'x' })).status).toBe(400);
    expect((await mgr.post(`/cash/approvals/${req2.id}/reject`, { reason: 'tidak jelas' })).body.data.status).toBe('REJECTED');
    expect((await mgr.post(`/cash/approvals/${req2.id}/approve`)).body.error.code).toBe('NOT_PENDING');
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(200_000);
    const acts = (await pool.query(`SELECT action FROM audit_logs WHERE action LIKE 'cash.request.%' ORDER BY created_at`)).rows.map((r) => r.action);
    expect(acts).toEqual(['cash.request.created', 'cash.request.approved', 'cash.request.created', 'cash.request.rejected']);
  });

  it('shift tidak bisa ditutup selama ada permintaan menunggu; persetujuan ditolak bila kas tidak lagi cukup', async () => {
    await bank(); const s = await shift(500_000);
    await mgr.post('/cash/settings', { limit: 100_000 });
    const req = { id: randomUUID(), cashSessionId: s.id, kind: 'OWNER_WITHDRAWAL', amount: 400_000, description: 'Owner ambil' };
    await kasir.post('/cash/outs', req);
    expect((await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 500_000 })).body.error.code).toBe('CASH_REQUEST_PENDING');
    for (let i = 0; i < 2; i++) expect((await kasir.post('/cash/outs', { ...req, id: randomUUID(), amount: 100_000 })).status).toBe(200);
    expect((await mgr.post(`/cash/approvals/${req.id}/approve`)).body.error.code).toBe('INSUFFICIENT_CASH');
    expect((await mgr.get('/cash/approvals?status=PENDING_APPROVAL')).body.data).toHaveLength(1);
    expect((await pool.query('SELECT count(*)::int n FROM cash_outs')).rows[0].n).toBe(2);
    await mgr.post(`/cash/approvals/${req.id}/reject`, { reason: 'kas tidak cukup' });
    expect((await kasir.post(`/cash-sessions/${s.id}/close`, { countedCash: 300_000 })).body.success).toBe(true);
  });
});

import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

describe('biaya tanpa uang keluar', () => {
  it('catat bernilai Rupiah; produk memakai harga jual x jumlah; idempoten; tidak menyentuh kas laci', async () => {
    await kasir.post('/cash-sessions/open', { openingCash: 100_000 });
    const before = (await kasir.get('/cash-sessions/current')).body.data.expectedCash;
    const id = randomUUID();
    const body = { id, kind: 'FREE_CHARGE', description: 'Tamu undangan owner', productId: await productId('Cumi Saus Padang'), quantity: 2 };
    const r = await kasir.post('/non-cash-costs', body);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ kind: 'FREE_CHARGE', amount: 90_000, basis: 'SELLING_PRICE', quantity: 2, status: 'POSTED' });
    await kasir.post('/non-cash-costs', body);
    expect((await pool.query('SELECT count(*)::int n FROM non_cash_costs')).rows[0].n).toBe(1);
    const manual = await kasir.post('/non-cash-costs', { id: randomUUID(), kind: 'EMPLOYEE_MEAL', description: 'Makan malam 8 orang', amount: 120_000, quantity: 8 });
    expect(manual.body.data).toMatchObject({ amount: 120_000, basis: 'MANUAL' });
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(before);
    expect((await pool.query('SELECT count(*)::int n FROM expenses')).rows[0].n).toBe(0);
  });

  it('validasi: nilai wajib, tanggal tidak masa depan, jenis valid, void butuh izin approver dan alasan', async () => {
    const base = { kind: 'FOOD_WASTE', description: 'Udang busuk' };
    expect((await kasir.post('/non-cash-costs', { ...base, id: randomUUID() })).body.error.code).toBe('AMOUNT_REQUIRED');
    expect((await kasir.post('/non-cash-costs', { ...base, id: randomUUID(), amount: 50_000, date: '2999-01-01' })).body.error.code).toBe('DATE_IN_FUTURE');
    expect((await kasir.post('/non-cash-costs', { ...base, id: randomUUID(), amount: 50_000, kind: 'LAINNYA' })).status).toBe(400);
    expect((await kasir.post('/non-cash-costs', { ...base, id: randomUUID(), amount: 0 })).status).toBe(400);
    const id = randomUUID();
    await kasir.post('/non-cash-costs', { ...base, id, amount: 50_000 });
    expect((await kasir.post(`/non-cash-costs/${id}/void`, { reason: 'salah input' })).status).toBe(403);
    expect((await mgr.post(`/non-cash-costs/${id}/void`, { reason: 'salah input' })).body.data.status).toBe('VOIDED');
    expect((await pool.query(`SELECT 1 FROM audit_logs WHERE action IN ('non_cash_cost.created','non_cash_cost.voided')`)).rowCount).toBe(2);
  });

  it('laporan pengeluaran menampilkan biaya non-kas terpisah dan tidak memasukkannya ke total; yang dibatalkan tidak dihitung', async () => {
    const a = randomUUID(); const b = randomUUID();
    await kasir.post('/non-cash-costs', { id: a, kind: 'EMPLOYEE_MEAL', description: 'Makan malam', amount: 100_000, quantity: 10 });
    await kasir.post('/non-cash-costs', { id: b, kind: 'EMPLOYEE_MEAL', description: 'Salah', amount: 999_000 });
    await mgr.post(`/non-cash-costs/${b}/void`, { reason: 'salah input' });
    const rep = (await mgr.get('/reports/expenses')).body.data;
    expect(rep.nonCash).toEqual([{ kind: 'EMPLOYEE_MEAL', count: 1, quantity: 10, amount: 100_000 }]);
    expect(rep.nonCashTotal).toBe(100_000);
    expect(rep.totals.amount).toBe(0);
    expect((await mgr.get('/reports/expenses/xlsx')).status).toBe(200);
    expect((await mgr.get('/reports/expenses/pdf')).status).toBe(200);
  });
});

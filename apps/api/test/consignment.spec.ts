import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

async function vendor() { return (await mgr.post('/consignment/vendors', { name: 'Pak Krupuk' })).body.data.id as string; }
const entry = (vendorId: string, kind: string, amount: number, extra: object = {}) => ({ id: randomUUID(), vendorId, kind, amount, ...extra });

describe('titipan (krupuk)', () => {
  it('penitip: hanya manager yang boleh kelola; nama unik; kasir bisa melihat', async () => {
    expect((await kasir.post('/consignment/vendors', { name: 'X1' })).status).toBe(403);
    await vendor();
    expect((await mgr.post('/consignment/vendors', { name: ' pak krupuk ' })).body.error.code).toBe('VENDOR_NAME_EXISTS');
    expect((await kasir.get('/consignment/vendors')).body.data).toHaveLength(1);
  });

  it('QRIS masuk butuh bukti, menambah saldo, idempoten, bukan penjualan/kas laci', async () => {
    const v = await vendor();
    await kasir.post('/cash-sessions/open', { openingCash: 100_000 });
    expect((await kasir.post('/consignment/entries', entry(v, 'QRIS_RECEIVED', 20_000))).body.error.code).toBe('REFERENCE_REQUIRED');
    const e = entry(v, 'QRIS_RECEIVED', 20_000, { reference: 'QR-001' });
    expect((await kasir.post('/consignment/entries', e)).status).toBe(200);
    await kasir.post('/consignment/entries', e);
    expect((await pool.query('SELECT count(*)::int n FROM consignment_entries')).rows[0].n).toBe(1);
    expect((await kasir.get('/consignment/vendors')).body.data[0]).toMatchObject({ received: 20_000, paid: 0, balance: 20_000 });
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(100_000);
    expect((await pool.query('SELECT count(*)::int n FROM payments')).rows[0].n).toBe(0);
  });

  it('bayar tunai butuh shift, tidak boleh melebihi saldo, mengurangi kas laci', async () => {
    const v = await vendor();
    await kasir.post('/consignment/entries', entry(v, 'QRIS_RECEIVED', 50_000, { reference: 'QR-1' }));
    expect((await kasir.post('/consignment/entries', entry(v, 'CASH_PAID', 10_000))).body.error.code).toBe('NO_OPEN_SHIFT');
    await kasir.post('/cash-sessions/open', { openingCash: 100_000 });
    expect((await kasir.post('/consignment/entries', entry(v, 'CASH_PAID', 60_000))).body.error.code).toBe('PAYOUT_EXCEEDS_BALANCE');
    expect((await kasir.post('/consignment/entries', entry(v, 'CASH_PAID', 30_000))).status).toBe(200);
    const cur = (await kasir.get('/cash-sessions/current')).body.data;
    expect(cur.cashConsignment).toBe(30_000);
    expect(cur.expectedCash).toBe(70_000);
    expect((await kasir.get('/consignment/vendors')).body.data[0].balance).toBe(20_000);
  });

  it('void: hanya manager; QRIS tak bisa dibatalkan bila saldo jadi negatif; bayar tunai dibatalkan mengembalikan kas', async () => {
    const v = await vendor();
    await kasir.post('/cash-sessions/open', { openingCash: 100_000 });
    const q = entry(v, 'QRIS_RECEIVED', 50_000, { reference: 'QR-1' }); const p = entry(v, 'CASH_PAID', 30_000);
    await kasir.post('/consignment/entries', q); await kasir.post('/consignment/entries', p);
    expect((await kasir.post(`/consignment/entries/${p.id}/void`, { reason: 'salah' })).status).toBe(403);
    expect((await mgr.post(`/consignment/entries/${q.id}/void`, { reason: 'salah input' })).body.error.code).toBe('BALANCE_NEGATIVE');
    expect((await mgr.post(`/consignment/entries/${p.id}/void`, { reason: 'salah input' })).body.data.status).toBe('VOIDED');
    expect((await kasir.get('/cash-sessions/current')).body.data.expectedCash).toBe(100_000);
    expect((await mgr.post(`/consignment/entries/${q.id}/void`, { reason: 'salah input' })).body.data.status).toBe('VOIDED');
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action LIKE 'consignment.%'`)).rows[0].n).toBeGreaterThanOrEqual(5);
  });

  it('laporan: saldo per penitip, arus kas laci dan pembanding QRIS memasukkan titipan; xlsx/pdf', async () => {
    const v = await vendor();
    const sid = (await kasir.post('/cash-sessions/open', { openingCash: 100_000 })).body.data.id;
    await kasir.post('/consignment/entries', entry(v, 'QRIS_RECEIVED', 50_000, { reference: 'QR-1' }));
    await kasir.post('/consignment/entries', entry(v, 'CASH_PAID', 30_000));
    const rep = (await mgr.get('/reports/consignment')).body.data;
    expect(rep.rows).toEqual([expect.objectContaining({ vendor: 'Pak Krupuk', received: 50_000, paid: 30_000, closing: 20_000 })]);
    expect(rep.totals.closing).toBe(20_000);
    expect((await mgr.get('/reports/consignment/xlsx')).status).toBe(200);
    expect((await mgr.get('/reports/consignment/pdf')).status).toBe(200);
    await kasir.post(`/cash-sessions/${sid}/close`, { countedCash: 70_000 });
    const cf = (await mgr.get('/reports/cashflow')).body.data;
    expect(cf.totals).toMatchObject({ consign: 30_000, expected: 70_000, difference: 0 });
    const sh = (await mgr.get('/reports/shifts')).body.data;
    expect(sh.rows[0].cashConsignment).toBe(30_000);
    const bank = (await mgr.get('/reports/bank')).body.data;
    expect(bank.qrisCheck.find((x: { label: string }) => x.label.startsWith('QRIS titipan')).amount).toBe(50_000);
  });
});

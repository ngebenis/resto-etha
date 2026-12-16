import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
async function bank() { return (await mgr.post('/bank/accounts', { name: 'BCA Operasional', openingBalance: 1_000_000, openingDate: '2020-01-01' })).body.data; }
async function qrisOrder(ref: string) {
  const orderId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(3) });
  await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Nasi Putih'), quantity: 2 }] });
  await kasir.post(`/orders/${orderId}/send`);
  await kasir.post(`/orders/${orderId}/checkout`);
  const pid = randomUUID();
  await kasir.post('/payments', { id: pid, orderId, method: 'QRIS_STATIC' });
  await kasir.post(`/payments/${pid}/verify`, { reference: ref });
}

describe('impor mutasi bank', () => {
  it('pratinjau mengusulkan jenis; impor idempoten; duplikat manual dilewati kecuali dipaksa; tervalidasi', async () => {
    const acc = await bank();
    const d = today();
    // catatan manual: ada biaya bank 6.500 hari ini
    await mgr.post('/bank/entries', { id: randomUUID(), bankAccountId: acc.id, date: d, kind: 'BANK_FEE', amount: 6_500, description: 'Biaya admin' });
    const rows = [
      { date: d, direction: 'IN', amount: 120_000, description: 'QRIS NOBU 12345', reference: 'Q-1' },
      { date: d, direction: 'IN', amount: 50_000, description: 'TRF DARI BUDI' },
      { date: d, direction: 'OUT', amount: 6_500, description: 'BIAYA ADM' },
      { date: d, direction: 'IN', amount: 50_000, description: 'TRF DARI BUDI' }, // kembar sah dalam satu berkas
    ];
    const pv = (await mgr.post(`/bank/accounts/${acc.id}/import/preview`, { rows })).body.data.rows;
    expect(pv.map((x: { kind: string }) => x.kind)).toEqual(['QRIS_SETTLEMENT', 'TRANSFER_IN', 'BANK_FEE', 'TRANSFER_IN']);
    expect(pv[2].duplicate).toBe('MANUAL');
    expect(pv.filter((x: { duplicate: string | null }) => x.duplicate).length).toBe(1);
    const r1 = await mgr.post(`/bank/accounts/${acc.id}/import`, { rows });
    expect(r1.body.data).toEqual({ inserted: 3, skippedImported: 0, skippedManual: 1 });
    const r2 = await mgr.post(`/bank/accounts/${acc.id}/import`, { rows }); // impor ulang berkas sama
    expect(r2.body.data).toEqual({ inserted: 0, skippedImported: 3, skippedManual: 1 });
    expect((await pool.query(`SELECT count(*)::int n FROM bank_entries WHERE source='IMPORT'`)).rows[0].n).toBe(3);
    expect((await mgr.get('/bank/accounts')).body.data[0].bookBalance).toBe(1_000_000 + 120_000 + 50_000 + 50_000 - 6_500);
    const forced = await mgr.post(`/bank/accounts/${acc.id}/import`, { rows: [{ ...rows[2], force: true }] });
    expect(forced.body.data.inserted).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='bank.import'`)).rows[0].n).toBe(3);
  });

  it('izin dan validasi: kasir 403; tanggal masa depan, sebelum saldo awal, jenis salah ditolak', async () => {
    const acc = await bank();
    const row = { date: today(), direction: 'IN', amount: 10_000, description: 'X' };
    expect((await kasir.post(`/bank/accounts/${acc.id}/import`, { rows: [row] })).status).toBe(403);
    expect((await mgr.post(`/bank/accounts/${acc.id}/import`, { rows: [{ ...row, date: '2999-01-01' }] })).body.error.code).toBe('IMPORT_ROW_INVALID');
    expect((await mgr.post(`/bank/accounts/${acc.id}/import`, { rows: [{ ...row, date: '2019-12-31' }] })).body.error.code).toBe('IMPORT_ROW_INVALID');
    expect((await mgr.post(`/bank/accounts/${acc.id}/import`, { rows: [{ ...row, kind: 'BANK_FEE' }] })).body.error.code).toBe('IMPORT_ROW_INVALID');
    expect((await mgr.post(`/bank/accounts/${acc.id}/import`, { rows: [] })).status).toBe(400);
    expect((await pool.query(`SELECT count(*)::int n FROM bank_entries`)).rows[0].n).toBe(0);
  });
});

describe('rekonsiliasi QRIS per transaksi', () => {
  it('laporan mencocokkan pembayaran QRIS POS dan titipan dengan mutasi QRIS bank; sisanya ditandai', async () => {
    const acc = await bank();
    await kasir.post('/cash-sessions/open', { openingCash: 100_000 });
    await qrisOrder('POS-REF-1'); // 10.000
    await qrisOrder('POS-REF-2'); // 10.000, tidak akan masuk rekening
    const v = (await mgr.post('/consignment/vendors', { name: 'Pak Krupuk' })).body.data.id;
    await kasir.post('/consignment/entries', { id: randomUUID(), vendorId: v, kind: 'QRIS_RECEIVED', amount: 25_000, reference: 'KRP-77' });
    const d = today();
    const rows = [
      { date: d, direction: 'IN', amount: 10_000, description: 'QRIS 1', reference: 'POS-REF-1', kind: 'QRIS_SETTLEMENT' },
      { date: d, direction: 'IN', amount: 25_000, description: 'QRIS krupuk', reference: 'KRP-77', kind: 'QRIS_SETTLEMENT' },
      { date: d, direction: 'IN', amount: 99_000, description: 'QRIS tak dikenal', kind: 'QRIS_SETTLEMENT' },
    ];
    await mgr.post(`/bank/accounts/${acc.id}/import`, { rows });
    const rep = (await mgr.get(`/reports/qrismatch?from=${d}&to=${d}`)).body.data;
    expect(rep.totals).toEqual({ matched: 2, matchedAmount: 35_000, unmatchedPos: 1, unmatchedPosAmount: 10_000, bankOnly: 1, bankOnlyAmount: 99_000 });
    expect(rep.rows.map((x: { status: string }) => x.status).sort()).toEqual(['Belum masuk rekening', 'Cocok', 'Cocok', 'Masuk rekening tanpa pembayaran']);
    expect(rep.rows.find((x: { label: string | null }) => x.label?.startsWith('Titipan'))).toMatchObject({ by: 'REFERENSI', status: 'Cocok' });
    expect((await kasir.get('/reports/qrismatch')).status).toBe(403);
    for (const f of ['pdf', 'xlsx']) expect((await mgr.get(`/reports/qrismatch/${f}?from=${d}&to=${d}`)).status).toBe(200);
  });
});

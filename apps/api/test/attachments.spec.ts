import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication; let mgr: Client; let kasir: Client; let dapur: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); dapur = await new Client(app).login('dapur');
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const att = (extra: object = {}) => ({ id: randomUUID(), filename: 'nota.png', contentType: 'image/png', dataBase64: PNG.toString('base64'), ...extra });

async function expense(c: Client) {
  const cat = (await c.get('/expenses/categories')).body.data[0].id;
  const id = randomUUID();
  const r = await c.post('/expenses', { id, categoryId: cat, description: 'Beli es batu', amount: 20_000, source: 'OTHER' });
  expect(r.status).toBe(200);
  return id;
}

describe('lampiran bukti pengeluaran', () => {
  it('unggah, daftar, unduh; idempoten; jumlah tampil di daftar pengeluaran', async () => {
    const id = await expense(kasir);
    const a = att();
    expect((await kasir.post(`/expenses/${id}/attachments`, a)).status).toBe(200);
    const again = await kasir.post(`/expenses/${id}/attachments`, a);
    expect(again.body.data).toHaveLength(1);
    expect((await pool.query('SELECT count(*)::int n FROM expense_attachments')).rows[0].n).toBe(1);
    const got = (await kasir.get(`/expenses/attachments/${a.id}`)).body.data;
    expect(got.contentType).toBe('image/png');
    expect(Buffer.from(got.dataBase64, 'base64').equals(PNG)).toBe(true);
    expect((await kasir.get('/expenses')).body.data.find((e: { id: string }) => e.id === id).attachmentCount).toBe(1);
  });

  it('menolak jenis palsu, bukan base64, terlalu besar, dan lebih dari 3 lampiran', async () => {
    const id = await expense(kasir);
    const fake = att({ contentType: 'application/pdf' });
    expect((await kasir.post(`/expenses/${id}/attachments`, fake)).body.error.code).toBe('ATTACHMENT_TYPE_INVALID');
    expect((await kasir.post(`/expenses/${id}/attachments`, att({ dataBase64: 'bukan base64!!' }))).body.error.code).toBe('VALIDATION_ERROR');
    expect((await kasir.post(`/expenses/${id}/attachments`, att({ contentType: 'text/html' }))).status).toBe(400);
    const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
    expect((await kasir.post(`/expenses/${id}/attachments`, att({ dataBase64: big.toString('base64') }))).body.error.code).toBe('ATTACHMENT_TOO_LARGE');
    for (let i = 0; i < 3; i++) expect((await kasir.post(`/expenses/${id}/attachments`, att())).status).toBe(200);
    expect((await kasir.post(`/expenses/${id}/attachments`, att())).body.error.code).toBe('ATTACHMENT_LIMIT');
  });

  it('izin: dapur ditolak; kasir lain tidak boleh melampirkan ke pengeluaran orang lain; manager boleh', async () => {
    const id = await expense(kasir);
    expect((await dapur.post(`/expenses/${id}/attachments`, att())).status).toBe(403);
    expect((await mgr.post(`/expenses/${id}/attachments`, att())).status).toBe(200);
    const id2 = await expense(mgr);
    expect((await kasir.post(`/expenses/${id2}/attachments`, att())).status).toBe(403);
  });

  it('hapus: hanya approver, wajib alasan, soft delete, tercatat di audit', async () => {
    const id = await expense(kasir);
    const a = att();
    await kasir.post(`/expenses/${id}/attachments`, a);
    expect((await kasir.post(`/expenses/attachments/${a.id}/remove`, { reason: 'salah foto' })).status).toBe(403);
    expect((await mgr.post(`/expenses/attachments/${a.id}/remove`, { reason: 'x' })).status).toBe(400);
    expect((await mgr.post(`/expenses/attachments/${a.id}/remove`, { reason: 'salah foto' })).body.data).toHaveLength(0);
    expect((await kasir.get(`/expenses/attachments/${a.id}`)).status).toBe(404);
    expect((await pool.query('SELECT count(*)::int n FROM expense_attachments')).rows[0].n).toBe(1);
    const acts = (await pool.query(`SELECT action FROM audit_logs WHERE action LIKE 'expense.attachment_%' ORDER BY created_at`)).rows.map((r) => r.action);
    expect(acts).toEqual(['expense.attachment_added', 'expense.attachment_removed']);
  });
});

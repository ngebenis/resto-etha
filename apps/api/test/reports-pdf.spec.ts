import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderPdf, formatCell, PdfSpec } from '../src/modules/reports/reports.pdf';
import { REPORT_PDF_TYPES } from '../src/modules/reports/reports.pdf-specs';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client;
let mgr: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); kasir = await new Client(app).login('kasir'); mgr = await new Client(app).login('manager'); });

async function paidOrder(table: number, lines: [string, number][]) {
  const orderId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(table) });
  await kasir.post(`/orders/${orderId}/items`, { items: await Promise.all(lines.map(async ([n, q]) => ({ id: randomUUID(), productId: await productId(n), quantity: q }))) });
  await kasir.post(`/orders/${orderId}/send`);
  const total = (await kasir.post(`/orders/${orderId}/checkout`)).body.data.total as number;
  if (!(await kasir.get('/cash-sessions/current')).body.data) await kasir.post('/cash-sessions/open', { openingCash: 100000 });
  await kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: total });
  return total;
}
const decode = (r: { body: { data: { dataBase64: string } } }) => Buffer.from(r.body.data.dataBase64, 'base64');
function pdfText(buf: Buffer): string | null {
  const probe = spawnSync('pdftotext', ['-v']);
  if (probe.error) return null; // pdftotext tidak terpasang: pemeriksaan isi dilewati (pemeriksaan struktur tetap jalan)
  const dir = mkdtempSync(join(tmpdir(), 'pdf-'));
  try { const f = join(dir, 'a.pdf'); writeFileSync(f, buf); return spawnSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }).stdout; } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('pembuat PDF (murni)', () => {
  const spec = (rows: number, reason = 'x'): PdfSpec => ({
    title: 'Laporan Uji', storeName: 'Resto Etha', period: 'Periode 01/12/2026 s.d. 16/12/2026', generatedAt: '16/12/2026 10:00', generatedBy: 'Manager', tz: 'Asia/Jakarta', notes: ['Catatan penting.'],
    sections: [{ cols: [{ key: 'd', header: 'Tanggal', type: 'date' }, { key: 'a', header: 'Nilai', type: 'money' }, { key: 'r', header: 'Alasan', type: 'text', weight: 3 }],
      rows: Array.from({ length: rows }, (_, i) => ({ d: '2026-12-01', a: 1000 * (i + 1), r: reason })), totals: { a: 123456789 } }],
  });

  it('banyak baris -> beberapa halaman, tajuk tabel diulang, nomor halaman benar, format Rupiah/tanggal', async () => {
    const trace: [number, string][] = [];
    const buf = await renderPdf(spec(120), { onText: (p, t) => trace.push([p, t]) });
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buf.subarray(-8).toString()).toContain('%%EOF');
    const pages = Math.max(...trace.map(([p]) => p));
    expect(pages).toBeGreaterThan(2);
    for (let p = 1; p <= pages; p++) expect(trace.some(([pg, t]) => pg === p && t === 'Tanggal')).toBe(true); // tajuk diulang
    expect(trace.some(([, t]) => t === `Halaman ${pages} dari ${pages}`)).toBe(true);
    expect(trace.some(([, t]) => t === 'Rp123.456.789')).toBe(true);
    expect(trace.some(([, t]) => t === '01/12/2026')).toBe(true);
    expect(trace.filter(([, t]) => t === 'Total')).toHaveLength(1);
  });

  it('alasan panjang dibungkus (tidak hilang diam-diam) dan karakter non-ASCII aman', async () => {
    const trace: string[] = [];
    await renderPdf(spec(1, 'Uang kembalian kurang karena salah hitung oleh kasir, sudah dicek ulang oleh supervisor — café'), { onText: (_p, t) => trace.push(t) });
    const joined = trace.join(' ');
    expect(joined).toContain('supervisor');
    expect(joined).toContain('cafe'); // diakritik dibuang, tanpa karakter rusak
    expect(joined).not.toContain('—');
  });

  it('formatCell', () => {
    expect(formatCell(-5000, 'money')).toBe('-Rp5.000');
    expect(formatCell('CASH', 'method')).toBe('Tunai');
    expect(formatCell(null)).toBe('-');
    expect(formatCell(true, 'bool')).toBe('Ya');
    expect(formatCell('2026-12-01', 'date')).toBe('01/12/2026');
  });
});

describe('GET /reports/:type/pdf', () => {
  it('semua jenis laporan menghasilkan PDF valid; kasir 403; jenis tak dikenal 404; tanggal salah 400', async () => {
    await paidOrder(1, [['Cumi Saus Padang', 2], ['Nasi Putih', 3]]);
    for (const type of REPORT_PDF_TYPES) {
      const r = await mgr.get(`/reports/${type}/pdf`);
      expect(r.status).toBe(200);
      const buf = decode(r);
      expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(r.body.data).toMatchObject({ contentType: 'application/pdf', bytes: buf.length });
      expect(r.body.data.filename).toMatch(new RegExp(`^laporan-${type}.*\\.pdf$`));
      if (type !== 'payroll') expect((await kasir.get(`/reports/${type}/pdf`)).status).toBe(403);
    }
    expect((await kasir.get('/reports/payroll/pdf')).status).toBe(403);
    expect((await mgr.get('/reports/rahasia/pdf')).status).toBe(404);
    expect((await mgr.get('/reports/sales/pdf?from=2026-13-40')).status).toBe(400);
    expect((await mgr.get('/reports/sales/pdf?from=2020-01-01&to=2026-12-01')).body.error.code).toBe('RANGE_TOO_LARGE');
    expect((await mgr.get('/reports/products/pdf?by=salah')).status).toBe(400);
    expect((await mgr.get('/reports/products/pdf?by=category')).body.data.filename).toContain('kategori');
  });

  it('isi PDF sama dengan angka laporan di layar (rekonsiliasi) dan ekspor tercatat di audit', async () => {
    const total = await paidOrder(2, [['Cumi Saus Padang', 1], ['Udang Rebus', 1]]);
    const json = (await mgr.get('/reports/sales')).body.data;
    expect(json.totals.total).toBe(total);
    const r = await mgr.get(`/reports/sales/pdf?from=${json.range.from}&to=${json.range.to}`);
    const text = pdfText(decode(r));
    if (text) {
      const rp = (n: number) => `Rp${n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
      expect(text).toContain('Laporan Penjualan');
      expect(text).toContain(rp(total));
      expect(text).toContain('Manager'); // pembuat
      const d = json.range.to as string;
      expect(text).toContain(`${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`);
    }
    const a = (await pool.query(`SELECT metadata FROM audit_logs WHERE action='report.exported' AND entity_id='sales'`)).rows;
    expect(a).toHaveLength(1);
    expect(a[0].metadata).toMatchObject({ format: 'pdf', from: json.range.from, to: json.range.to });
  });

  it('laporan kosong tetap menghasilkan PDF dengan pesan "Tidak ada data"', async () => {
    const r = await mgr.get('/reports/voids/pdf');
    expect(r.status).toBe(200);
    const text = pdfText(decode(r));
    if (text) expect(text).toContain('Tidak ada data');
  });

  it('gaji butuh hr.view dan PDF diberi catatan rahasia', async () => {
    const r = await mgr.get('/reports/payroll/pdf');
    expect(r.status).toBe(200);
    const text = pdfText(decode(r));
    if (text) expect(text).toContain('Rahasia');
  });
});

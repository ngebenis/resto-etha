import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as ExcelJS from 'exceljs';
import { renderXlsx, wallClock } from '../src/modules/reports/reports.xlsx';
import { PdfSpec } from '../src/modules/reports/reports.pdf';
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
const load = async (r: { body: { data: { dataBase64: string } } }) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(r.body.data.dataBase64, 'base64') as unknown as ExcelJS.Buffer);
  return wb;
};
const allCells = (ws: ExcelJS.Worksheet) => { const out: ExcelJS.CellValue[] = []; ws.eachRow((row) => row.eachCell((c) => out.push(c.value))); return out; };

describe('pembuat Excel (murni)', () => {
  const spec: PdfSpec = {
    title: 'Laporan Uji', storeName: 'Resto Etha', period: 'Periode X', generatedAt: '16/12/2026 10:00', generatedBy: 'Manager', tz: 'Asia/Jakarta', notes: ['Catatan.'],
    sections: [
      { title: 'Rincian/Harian: [uji]?', cols: [{ key: 'd', header: 'Tanggal', type: 'date' }, { key: 'w', header: 'Waktu', type: 'datetime' }, { key: 'a', header: 'Nilai', type: 'money' }, { key: 'n', header: 'Jumlah', type: 'int' }, { key: 't', header: 'Ket', type: 'text' }],
        rows: [{ d: '2026-12-01', w: '2026-12-01T03:30:00Z', a: 12500, n: 3, t: 'ok' }, { a: -5000, n: 0, t: null }], totals: { a: 7500, n: 3 } },
      { title: 'Rincian/Harian: [uji]?', cols: [{ key: 'l', header: 'Keterangan' }, { key: 'v', header: 'Nilai' }], rows: [{ l: 'A', v: 1500, v$t: 'money' }, { l: 'B', v: 2, v$t: 'int' }] },
    ],
  };

  it('angka tetap numerik, tanggal jadi tanggal, nama sheet valid dan unik, total & catatan ada', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await renderXlsx(spec)) as unknown as ExcelJS.Buffer);
    expect(wb.worksheets).toHaveLength(2);
    const names = wb.worksheets.map((w) => w.name);
    expect(new Set(names).size).toBe(2);
    for (const n of names) { expect(n.length).toBeLessThanOrEqual(31); expect(n).not.toMatch(/[\\/?*[\]:]/); }
    const cells = allCells(wb.worksheets[0]);
    expect(cells).toContain(12500); expect(cells).toContain(-5000); expect(cells).toContain(7500); expect(cells).toContain(3);
    expect(cells.some((c) => c instanceof Date && c.toISOString().startsWith('2026-12-01T10:30'))).toBe(true); // 03:30Z = 10:30 WIB
    expect(cells.some((c) => c instanceof Date && c.toISOString().startsWith('2026-12-01T00:00'))).toBe(true);
    expect(cells.some((c) => typeof c === 'string' && c.includes('Catatan.'))).toBe(true);
    const s2 = allCells(wb.worksheets[1]);
    expect(s2).toContain(1500); expect(s2).toContain(2); // tabel Keterangan/Nilai: tipe per baris
  });

  it('wallClock menolak nilai tidak valid', () => {
    expect(wallClock('bukan tanggal', 'Asia/Jakarta')).toBeNull();
  });
});

describe('GET /reports/:type/xlsx', () => {
  it('semua jenis laporan menghasilkan file xlsx valid; kasir 403; jenis tak dikenal 404; tanggal salah 400', async () => {
    await paidOrder(1, [['Cumi Saus Padang', 2], ['Nasi Putih', 3]]);
    for (const type of REPORT_PDF_TYPES) {
      const r = await mgr.get(`/reports/${type}/xlsx`);
      expect(r.status).toBe(200);
      expect(Buffer.from(r.body.data.dataBase64, 'base64').subarray(0, 2).toString()).toBe('PK');
      expect(r.body.data.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      expect(r.body.data.filename).toMatch(new RegExp(`^laporan-${type}.*\\.xlsx$`));
      expect((await load(r)).worksheets.length).toBeGreaterThan(0);
      if (type !== 'payroll') expect((await kasir.get(`/reports/${type}/xlsx`)).status).toBe(403);
    }
    expect((await kasir.get('/reports/payroll/xlsx')).status).toBe(403);
    expect((await mgr.get('/reports/rahasia/xlsx')).status).toBe(404);
    expect((await mgr.get('/reports/sales/xlsx?from=2026-13-40')).status).toBe(400);
    expect((await mgr.get('/reports/sales/xlsx?from=2020-01-01&to=2026-12-01')).body.error.code).toBe('RANGE_TOO_LARGE');
  });

  it('total di Excel sama dengan laporan di layar dan ekspor tercatat dengan format xlsx', async () => {
    const total = await paidOrder(2, [['Cumi Saus Padang', 1], ['Udang Rebus', 1]]);
    const json = (await mgr.get('/reports/sales')).body.data;
    const wb = await load(await mgr.get(`/reports/sales/xlsx?from=${json.range.from}&to=${json.range.to}`));
    const cells = wb.worksheets.flatMap((w) => allCells(w));
    expect(cells).toContain(total);
    expect(cells.some((c) => c === 'Manager' || (typeof c === 'string' && c.includes('Manager')))).toBe(true);
    const a = (await pool.query(`SELECT metadata FROM audit_logs WHERE action='report.exported' AND entity_id='sales'`)).rows;
    expect(a).toHaveLength(1);
    expect(a[0].metadata).toMatchObject({ format: 'xlsx', from: json.range.from, to: json.range.to });
  });

  it('gaji butuh hr.view', async () => {
    expect((await mgr.get('/reports/payroll/xlsx')).status).toBe(200);
  });
});

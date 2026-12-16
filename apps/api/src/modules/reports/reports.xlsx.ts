import ExcelJS from 'exceljs';
import { ColType, PdfSpec, cellType, formatCell } from './reports.pdf';

/**
 * Ekspor Excel dari struktur data yang sama dengan PDF (PdfSpec): angka tetap ANGKA (bukan teks) agar bisa dijumlah,
 * difilter, dan dipakai pivot. Uang = bilangan bulat Rupiah dengan format tampilan "Rp". Setiap bagian laporan = satu lembar.
 */
const MONEY_FMT = '"Rp"#,##0;[Red]-"Rp"#,##0';

/** Waktu dinding zona waktu toko sebagai Date UTC (Excel tidak mengenal zona waktu: yang tampil = jam dinding toko). */
export function wallClock(iso: string, tz: string): Date | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second));
}
function dateOnly(v: string): Date | null { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null; }

function cellValue(v: unknown, t: ColType | undefined, tz: string): ExcelJS.CellValue {
  if (v === null || v === undefined || v === '') return null;
  switch (t) {
    case 'money': case 'int': { const n = Number(v); return Number.isFinite(n) ? n : null; }
    case 'date': return dateOnly(String(v)) ?? String(v);
    case 'datetime': return wallClock(String(v), tz) ?? String(v);
    case 'method': case 'bool': return formatCell(v, t, tz);
    default: return String(v);
  }
}
const fmtFor = (t?: ColType) => (t === 'money' ? MONEY_FMT : t === 'int' ? '#,##0.####' : t === 'date' ? 'dd/mm/yyyy' : t === 'datetime' ? 'dd/mm/yyyy hh:mm' : undefined);

function sheetName(raw: string, used: Set<string>): string {
  let n = raw.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Laporan';
  let k = 2; const base = n;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 28)} ${k++}`;
  used.add(n.toLowerCase());
  return n;
}

export async function renderXlsx(spec: PdfSpec): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Resto Etha POS'; wb.created = new Date();
  wb.title = spec.title;
  const used = new Set<string>();

  spec.sections.forEach((sec, idx) => {
    const ws = wb.addWorksheet(sheetName(sec.title ?? spec.title, used), { views: [] });
    ws.addRow([spec.title]).font = { bold: true, size: 14 };
    ws.addRow([`${spec.storeName} | ${spec.period}`]);
    ws.addRow([`Dibuat ${spec.generatedAt} oleh ${spec.generatedBy}`]).font = { color: { argb: 'FF64748B' }, size: 9 };
    if (sec.title && sec.title !== spec.title) ws.addRow([sec.title]).font = { bold: true };
    ws.addRow([]);
    const headerRowNo = ws.rowCount + 1;
    const hr = ws.addRow(sec.cols.map((c) => c.header));
    hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });

    if (!sec.rows.length) ws.addRow([sec.emptyText ?? 'Tidak ada data pada periode ini.']);
    for (const r of sec.rows) {
      const row = ws.addRow(sec.cols.map((c) => cellValue(r[c.key], cellType(r, c), spec.tz)));
      row.eachCell({ includeEmpty: true }, (cell, i) => { const col = sec.cols[i - 1]; if (!col) return; const ty = cellType(r, col); const f = fmtFor(ty); if (f) { cell.numFmt = f; cell.alignment = { horizontal: 'right' }; } else if ((ty ?? 'text') === 'text') cell.alignment = { wrapText: true, vertical: 'top' }; });
    }
    if (sec.totals && sec.rows.length) {
      const row = ws.addRow(sec.cols.map((c, i) => (i === 0 ? 'Total' : cellValue(sec.totals![c.key], c.type, spec.tz))));
      row.font = { bold: true };
      row.eachCell({ includeEmpty: true }, (cell, i) => { const col = sec.cols[i - 1]; if (col && i > 1) { const f = fmtFor(col.type); if (f) cell.numFmt = f; } cell.border = { top: { style: 'medium' } }; });
    }

    // Lebar kolom dari isi terpanjang (dibatasi), tajuk dibekukan, filter otomatis pada tabel.
    sec.cols.forEach((c, i) => {
      const lens = [c.header.length, ...sec.rows.map((r) => formatCell(r[c.key], cellType(r, c), spec.tz).length)];
      ws.getColumn(i + 1).width = Math.min(48, Math.max(10, Math.max(...lens) + 3));
    });
    if (sec.rows.length) {
      ws.views = [{ state: 'frozen', ySplit: headerRowNo }];
      ws.autoFilter = { from: { row: headerRowNo, column: 1 }, to: { row: headerRowNo + sec.rows.length, column: sec.cols.length } };
    }
    if (idx === 0 && spec.notes.length) {
      ws.addRow([]);
      ws.addRow(['Catatan']).font = { bold: true };
      for (const n of spec.notes) { const r = ws.addRow([n]); r.alignment = { wrapText: false }; r.font = { size: 9 }; }
    }
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

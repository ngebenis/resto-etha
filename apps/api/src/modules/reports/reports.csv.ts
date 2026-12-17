import { PdfSpec, cellType, formatCell } from './reports.pdf';

/**
 * Ekspor CSV dari PdfSpec yang sama dengan PDF/Excel. Untuk dibuka di Excel/Google Sheets atau diolah program:
 * angka mentah (uang = Rupiah bulat tanpa "Rp" dan pemisah ribuan), tanggal ISO (YYYY-MM-DD), UTF-8 dengan BOM.
 * Laporan dengan beberapa bagian ditulis berurutan, tiap bagian diawali judul dan dipisah baris kosong.
 */
const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** Cegah injeksi rumus spreadsheet: sel teks yang diawali = + - @ diberi tanda petik di depan. */
const safeText = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

export function renderCsv(spec: PdfSpec): Buffer {
  const lines: string[] = [];
  const push = (cells: string[]) => lines.push(cells.map(esc).join(','));
  push([spec.title]); push([`${spec.storeName} | ${spec.period}`]); push([`Dibuat ${spec.generatedAt} oleh ${spec.generatedBy}`]);
  for (const sec of spec.sections) {
    lines.push('');
    if (sec.title) push([sec.title]);
    push(sec.cols.map((c) => c.header));
    if (!sec.rows.length) push([sec.emptyText ?? 'Tidak ada data pada periode ini.']);
    const cell = (r: Record<string, unknown>, ci: number) => {
      const col = sec.cols[ci]; const t = cellType(r as never, col); const v = r[col.key];
      if (v === null || v === undefined || v === '') return '';
      if (t === 'money' || t === 'int') { const n = Number(v); return Number.isFinite(n) ? String(n) : safeText(String(v)); }
      if (t === 'date') return String(v).slice(0, 10);
      if (t === 'datetime') { const f = formatCell(v, t, spec.tz); return f; }
      return safeText(formatCell(v, t, spec.tz));
    };
    for (const r of sec.rows) push(sec.cols.map((_, ci) => cell(r as Record<string, unknown>, ci)));
    if (sec.totals) push(sec.cols.map((c, i) => (i === 0 ? 'Total' : sec.totals![c.key] === undefined ? '' : (c.type === 'money' || c.type === 'int') ? String(Number(sec.totals![c.key])) : safeText(String(sec.totals![c.key])))));
  }
  if (spec.notes.length) { lines.push(''); for (const n of spec.notes) push([`Catatan: ${n}`]); }
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

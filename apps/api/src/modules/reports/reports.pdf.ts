import PDFDocument from 'pdfkit';
import { REPORT_LOGO_PNG, REPORT_LOGO_RATIO } from './report-logo';
import { formatRupiah, toPrintable } from '@resto/shared';

/**
 * Pembuat PDF laporan (murni; tanpa database). Angka berasal dari ReportsService yang sama dengan layar laporan,
 * sehingga PDF dan layar selalu sama. Font bawaan PDF (Helvetica): teks dipaksa ASCII agar aman di semua pembaca PDF.
 */
export type ColType = 'text' | 'int' | 'money' | 'date' | 'datetime' | 'method' | 'bool';
export interface PdfCol { key: string; header: string; type?: ColType; weight?: number }
/** Baris boleh menimpa tipe kolom per sel lewat kunci `<kolom>$t` (mis. `value$t: 'money'`), untuk tabel Keterangan/Nilai bertipe campur. */
export type PdfRow = Record<string, unknown>;
export const cellType = (r: PdfRow, c: PdfCol): ColType | undefined => (r[`${c.key}$t`] as ColType | undefined) ?? c.type;
export interface PdfSection { title?: string; cols: PdfCol[]; rows: PdfRow[]; totals?: PdfRow; emptyText?: string }
export interface PdfSpec {
  title: string; storeName: string; period: string; generatedAt: string; generatedBy: string;
  sections: PdfSection[]; notes: string[]; tz: string;
}
export interface RenderOptions { compress?: boolean; onText?: (page: number, text: string) => void }

const METHOD: Record<string, string> = { CASH: 'Tunai', QRIS_STATIC: 'QRIS statis' };

export function formatCell(v: unknown, t: ColType = 'text', tz = 'Asia/Jakarta'): string {
  if (v === null || v === undefined || v === '') return '-';
  switch (t) {
    case 'money': return formatRupiah(Number(v));
    case 'int': return String(Number(v));
    case 'bool': return v ? 'Ya' : 'Tidak';
    case 'method': return METHOD[String(v)] ?? String(v);
    case 'date': { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v)); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v); }
    case 'datetime': return new Date(String(v)).toLocaleString('id-ID', { timeZone: tz, dateStyle: 'short', timeStyle: 'short', hour12: false });
    default: return String(v);
  }
}
const isNum = (t?: ColType) => t === 'money' || t === 'int';

export function renderPdf(spec: PdfSpec, opt: RenderOptions = {}): Promise<Buffer> {
  const wide = spec.sections.some((s) => s.cols.length > 7);
  const doc = new PDFDocument({ size: 'A4', layout: wide ? 'landscape' : 'portrait', margin: 36, bufferPages: true, compress: opt.compress ?? true,
    info: { Title: toPrintable(spec.title), Author: 'Resto Etha POS', Creator: 'Resto Etha POS' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const M = 36;
  const W = doc.page.width - M * 2;
  const bottom = () => doc.page.height - M - 20;
  let pageNo = 1;
  doc.on('pageAdded', () => { pageNo++; });
  const text = (s: string, x: number, y: number, o: { width: number; align?: 'left' | 'right' | 'center'; bold?: boolean; size?: number }) => {
    let t = toPrintable(s);
    const font = o.bold ? 'Helvetica-Bold' : 'Helvetica';
    const size = o.size ?? 8;
    doc.font(font).fontSize(size);
    // Satu baris tetap: potong dengan "..." bila melebihi lebar kolom (pdfkit membungkus teks bila tidak dipotong sendiri).
    if (doc.widthOfString(t) > o.width) {
      while (t.length > 1 && doc.widthOfString(t + '...') > o.width) t = t.slice(0, -1);
      t += '...';
    }
    opt.onText?.(pageNo, t);
    const w = doc.widthOfString(t);
    const px = o.align === 'right' ? x + o.width - w : o.align === 'center' ? x + (o.width - w) / 2 : x;
    doc.text(t, px, y, { lineBreak: false });
  };

  /** Pecah teks kolom menjadi maks. `maxLines` baris (kata dibungkus; baris terakhir dipotong dengan "..."). */
  const wrap = (s: string, width: number, maxLines = 3): string[] => {
    const t = toPrintable(s);
    doc.font('Helvetica').fontSize(8);
    const out: string[] = []; let line = '';
    for (const word of t.split(' ')) {
      let w = word;
      while (doc.widthOfString(w) > width) { // kata lebih lebar dari kolom
        let k = w.length; while (k > 1 && doc.widthOfString(w.slice(0, k)) > width) k--;
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, k)); w = w.slice(k);
      }
      const cand = line ? `${line} ${w}` : w;
      if (doc.widthOfString(cand) <= width) line = cand; else { out.push(line); line = w; }
    }
    if (line || !out.length) out.push(line);
    if (out.length > maxLines) { out.length = maxLines; out[maxLines - 1] = out[maxLines - 1].replace(/.{0,3}$/, '') + '...'; }
    return out;
  };

  // Kepala dokumen
  const logoH = 38;
  const headW = W - logoH * REPORT_LOGO_RATIO - 12; // teks kepala tidak boleh menimpa logo
  doc.image(REPORT_LOGO_PNG, M + W - logoH * REPORT_LOGO_RATIO, M, { height: logoH }); // kanan atas; teks kepala tetap di kiri
  text(spec.title, M, M + 12, { width: headW, bold: true, size: 16 });
  text(`${spec.storeName}  |  ${spec.period}`, M, M + 34, { width: headW, size: 9 });
  text(`Dibuat ${spec.generatedAt} oleh ${spec.generatedBy}`, M, M + 46, { width: W, size: 8 });
  let y = M + 66;

  const rowH = 14;
  const ensure = (need: number, redraw?: () => void) => { if (y + need > bottom()) { doc.addPage(); y = M; redraw?.(); } };

  for (const sec of spec.sections) {
    if (sec.title) { ensure(rowH * 3); text(sec.title, M, y, { width: W, bold: true, size: 10.5 }); y += 18; }
    const tw = sec.cols.reduce((s, c) => s + (c.weight ?? (isNum(c.type) ? 1 : c.type === 'datetime' ? 1.3 : 1.6)), 0);
    const widths = sec.cols.map((c) => (W * (c.weight ?? (isNum(c.type) ? 1 : c.type === 'datetime' ? 1.3 : 1.6))) / tw);
    const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((s, w) => s + w, 0));
    const header = () => {
      sec.cols.forEach((c, i) => text(c.header, xs[i] + 2, y + 2, { width: widths[i] - 4, align: isNum(c.type) ? 'right' : 'left', bold: true }));
      doc.moveTo(M, y + rowH - 1).lineTo(M + W, y + rowH - 1).lineWidth(0.6).strokeColor('#475569').stroke();
      y += rowH;
    };
    if (!sec.rows.length) { text(sec.emptyText ?? 'Tidak ada data pada periode ini.', M, y, { width: W, size: 9 }); y += rowH + 8; continue; }
    ensure(rowH * 3); header();
    for (const r of sec.rows) {
      // Kolom teks boleh membungkus (maks. 3 baris) agar alasan/catatan tidak terpotong; kolom angka satu baris.
      const cells = sec.cols.map((c, ci) => { const ty = cellType(r, c); const v = formatCell(r[c.key], ty, spec.tz); return (ty ?? 'text') === 'text' ? wrap(v, widths[ci] - 4) : [v]; });
      const lines = Math.max(1, ...cells.map((c) => c.length));
      const h = lines === 1 ? rowH : lines * 10 + 4;
      ensure(h, header);
      cells.forEach((ls, ci) => ls.forEach((ln, li) => text(ln, xs[ci] + 2, y + 2 + li * 10, { width: widths[ci] - 4, align: isNum(cellType(r, sec.cols[ci])) ? 'right' : 'left' })));
      doc.moveTo(M, y + h - 1).lineTo(M + W, y + h - 1).lineWidth(0.25).strokeColor('#cbd5e1').stroke();
      y += h;
    }
    if (sec.totals) {
      ensure(rowH + 2, header);
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.8).strokeColor('#0f172a').stroke();
      sec.cols.forEach((c, i) => {
        const v = i === 0 ? 'Total' : sec.totals![c.key] === undefined ? '' : formatCell(sec.totals![c.key], c.type, spec.tz);
        if (v) text(v, xs[i] + 2, y + 3, { width: widths[i] - 4, align: i > 0 && isNum(c.type) ? 'right' : 'left', bold: true });
      });
      y += rowH + 2;
    }
    y += 10;
  }

  if (spec.notes.length) {
    ensure(rowH * 3);
    text('Catatan', M, y, { width: W, bold: true, size: 9 }); y += 13;
    for (const n of spec.notes) {
      const t = toPrintable(n);
      const h = doc.font('Helvetica').fontSize(8).heightOfString(t, { width: W - 10 });
      ensure(h + 4);
      opt.onText?.(pageNo, t);
      doc.font('Helvetica').fontSize(8).text(t, M + 10, y, { width: W - 10, lineBreak: true });
      y += h + 4;
    }
  }

  // Nomor halaman (setelah semua halaman diketahui)
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const saved = doc.page.margins.bottom; doc.page.margins.bottom = 0; // cegah pdfkit membuat halaman baru untuk teks footer
    const t = `Halaman ${i + 1} dari ${range.count}`;
    opt.onText?.(i + 1, t);
    doc.font('Helvetica').fontSize(8).fillColor('#64748b');
    doc.text(t, M + W - doc.widthOfString(t), doc.page.height - M + 4, { lineBreak: false });
    doc.fillColor('#000000'); doc.page.margins.bottom = saved;
  }
  doc.end();
  return done;
}

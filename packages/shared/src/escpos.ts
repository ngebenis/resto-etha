/** Pembuat byte ESC/POS (murni, tanpa dependensi) + layout struk pelanggan dan tiket dapur. */
import { formatRupiah } from './money';
import { RECEIPT_LOGO } from './logo';

export type PaperWidth = 58 | 80;
/** Jumlah karakter per baris dengan font A standar. Printer tertentu bisa berbeda; uji dengan model aktual. */
export const PAPER_COLS: Record<PaperWidth, number> = { 58: 32, 80: 48 };
/** Batas jumlah kolom yang boleh diatur per printer (menimpa nilai otomatis dari lebar kertas). */
export const MIN_COLS = 20;
export const MAX_COLS = 64;
export const effectiveCols = (width: PaperWidth, cols?: number | null): number => (cols && cols >= MIN_COLS && cols <= MAX_COLS ? Math.floor(cols) : PAPER_COLS[width]);

/** Printer thermal umumnya hanya aman untuk ASCII (code page default). Diakritik dibuang, karakter lain jadi '?'. */
export function toPrintable(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?');
}

export function wrapText(s: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of toPrintable(s).split(' ')) {
    let w = word;
    while (w.length > width) { // kata lebih panjang dari baris
      if (line) { out.push(line); line = ''; }
      out.push(w.slice(0, width)); w = w.slice(width);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= width) line += ' ' + w;
    else { out.push(line); line = w; }
  }
  if (line || !out.length) out.push(line);
  return out;
}

export class EscPos {
  private bytes: number[] = [];
  private lines: string[] = [];
  readonly cols: number;
  constructor(readonly width: PaperWidth, cols?: number | null) { this.cols = effectiveCols(width, cols); this.raw(0x1b, 0x40); } // ESC @ : reset printer

  private raw(...b: number[]) { this.bytes.push(...b); return this; }
  align(a: 'left' | 'center' | 'right') { return this.raw(0x1b, 0x61, a === 'left' ? 0 : a === 'center' ? 1 : 2); }
  bold(on: boolean) { return this.raw(0x1b, 0x45, on ? 1 : 0); }
  /** 1 = normal, 2 = tinggi+lebar ganda. */
  size(n: 1 | 2) { return this.raw(0x1d, 0x21, n === 2 ? 0x11 : 0); }
  /** Satu baris (sudah dipotong ke lebar kolom; pada ukuran 2 lebar efektif setengahnya). */
  text(s: string, opt: { align?: 'left' | 'center' | 'right'; bold?: boolean; size?: 1 | 2 } = {}) {
    const eff = opt.size === 2 ? Math.floor(this.cols / 2) : this.cols;
    this.align(opt.align ?? 'left').bold(!!opt.bold).size(opt.size ?? 1);
    for (const l of wrapText(s, eff)) {
      this.lines.push(l);
      // Tanpa Buffer (Node-only): modul ini juga berjalan di browser/WebView tablet. Teks sudah dipaksa ASCII.
      for (let i = 0; i < l.length; i++) this.bytes.push(l.charCodeAt(i) & 0xff);
      this.bytes.push(0x0a);
    }
    return this.bold(false).size(1).align('left');
  }
  /** Cetak bitmap 1-bit (GS v 0), dikirim per pita 96 baris agar tidak melebihi buffer printer kecil. Diratakan sesuai align(). */
  image(logo: { widthBytes: number; height: number; dataBase64: string }, align: 'left' | 'center' | 'right' = 'center') {
    const bin = atob(logo.dataBase64); // atob tersedia di Node 16+ dan browser/WebView
    this.align(align);
    for (let y0 = 0; y0 < logo.height; y0 += 96) {
      const h = Math.min(96, logo.height - y0);
      this.raw(0x1d, 0x76, 0x30, 0x00, logo.widthBytes & 0xff, logo.widthBytes >> 8, h & 0xff, h >> 8);
      for (let i = y0 * logo.widthBytes; i < (y0 + h) * logo.widthBytes; i++) this.bytes.push(bin.charCodeAt(i));
    }
    this.lines.push('[LOGO]');
    return this.align('left');
  }
  /** Kiri rata kiri, kanan rata kanan dalam satu baris; bila tidak muat, kiri dibungkus. */
  row(left: string, right: string) {
    const r = toPrintable(right);
    const room = this.cols - r.length - 1;
    const ls = wrapText(left, Math.max(8, room));
    ls.forEach((l, i) => {
      const last = i === ls.length - 1;
      const pad = last ? Math.max(1, this.cols - l.length - r.length) : 0;
      this.text(last ? l + ' '.repeat(pad) + r : l);
    });
    return this;
  }
  hr(ch = '-') { return this.text(ch.repeat(this.cols)); }
  feed(n = 1) { for (let i = 0; i < n; i++) { this.lines.push(''); this.bytes.push(0x0a); } return this; }
  /** Potong kertas parsial setelah feed. */
  cut() { return this.feed(3).raw(0x1d, 0x56, 0x42, 0x00); }
  toBytes(): Uint8Array { return Uint8Array.from(this.bytes); }
  plainText(): string { return this.lines.join('\n'); }
}

export interface ReceiptData {
  storeName: string;
  orderNo: string;
  tableLabel: string;       // "Meja 4" / "Takeaway"
  printedAt: string;        // sudah diformat sesuai zona waktu toko
  cashier: string;
  items: { name: string; quantity: number; unitPrice: number; lineTotal: number; note?: string | null; modifiers?: string[] }[];
  subtotal: number;
  discount: number;
  charges: { name: string; rateBps: number; amount: number }[];
  total: number;
  payment: { method: 'CASH' | 'QRIS_STATIC'; tendered?: number | null; change?: number | null; reference?: string | null };
  refundedAmount?: number;
  /** Cetak ulang: struk diberi tanda SALINAN agar tidak dikira struk asli kedua. */
  copyNo?: number;
  /** Cetak logo di kepala struk (default ya). Matikan per printer bila printer tidak mendukung bitmap. */
  logo?: boolean;
}

export function renderReceipt(d: ReceiptData, width: PaperWidth, cols?: number | null): EscPos {
  const p = new EscPos(width, cols);
  if (d.logo !== false) p.image(RECEIPT_LOGO[width]);
  p.text(d.storeName, { align: 'center', bold: true, size: 2 });
  if (d.copyNo) p.text(`*** SALINAN #${d.copyNo} - BUKAN STRUK ASLI ***`, { align: 'center', bold: true });
  p.hr();
  p.row('No', d.orderNo).row('Meja', d.tableLabel).row('Waktu', d.printedAt).row('Kasir', d.cashier).hr();
  for (const i of d.items) {
    p.text(i.name, { bold: true });
    for (const m of i.modifiers ?? []) p.text(`  + ${m}`);
    if (i.note) p.text(`  "${i.note}"`);
    p.row(`  ${i.quantity} x ${formatRupiah(i.unitPrice)}`, formatRupiah(i.lineTotal));
  }
  p.hr();
  p.row('Subtotal', formatRupiah(d.subtotal));
  if (d.discount > 0) p.row('Diskon', `-${formatRupiah(d.discount)}`);
  for (const c of d.charges) p.row(`${c.name} (${c.rateBps / 100}%)`, formatRupiah(c.amount));
  p.hr('=').text('', {}).bold(true);
  p.row('TOTAL', formatRupiah(d.total)).bold(false).hr();
  if (d.payment.method === 'CASH') {
    p.row('Tunai', formatRupiah(d.payment.tendered ?? d.total)).row('Kembali', formatRupiah(d.payment.change ?? 0));
  } else {
    p.row('QRIS (terverifikasi kasir)', formatRupiah(d.total));
    if (d.payment.reference) p.row('Ref', d.payment.reference);
  }
  if ((d.refundedAmount ?? 0) > 0) p.row('Sudah di-refund', formatRupiah(d.refundedAmount!));
  p.feed(1).text('Terima kasih', { align: 'center' });
  return p.cut();
}

export interface KitchenTicketData {
  stationName: string;
  orderNo: string;
  tableLabel: string;
  batchNo: number;
  printedAt: string;
  items: { name: string; quantity: number; note?: string | null; modifiers?: string[] }[];
}

export function renderKitchenTicket(d: KitchenTicketData, width: PaperWidth, cols?: number | null): EscPos {
  const p = new EscPos(width, cols);
  p.text(d.stationName, { align: 'center', bold: true });
  p.text(d.tableLabel, { align: 'center', bold: true, size: 2 });
  p.text(d.batchNo > 1 ? `TAMBAHAN #${d.batchNo}` : 'PESANAN BARU', { align: 'center', bold: true });
  p.row(d.orderNo, d.printedAt).hr();
  for (const i of d.items) {
    p.text(`${i.quantity} x ${i.name}`, { bold: true, size: 2 });
    for (const m of i.modifiers ?? []) p.text(`   + ${m}`);
    if (i.note) p.text(`   CATATAN: ${i.note}`, { bold: true });
  }
  p.hr();
  return p.cut();
}

/**
 * Halaman tes + penggaris kalibrasi. Penggaris berisi tepat `kolom` karakter: bila printer memecahnya jadi dua baris,
 * kolom terlalu besar; bila baris berakhir jauh sebelum tepi kertas, kolom bisa diperbesar.
 */
export function renderTestPage(printerName: string, width: PaperWidth, when: string, cols?: number | null, logo = true): EscPos {
  const p = new EscPos(width, cols);
  const n = p.cols;
  if (logo) p.image(RECEIPT_LOGO[width]);
  p.text('TES CETAK', { align: 'center', bold: true, size: 2 }).text(printerName, { align: 'center' });
  p.text(`Kertas ${width} mm / ${n} kolom${cols ? ' (diatur manual)' : ' (otomatis)'}`, { align: 'center' }).text(when, { align: 'center' }).hr();
  p.text('1234567890'.repeat(Math.ceil(n / 10)).slice(0, n)); // penggaris: harus tepat satu baris
  p.text(`<${'-'.repeat(Math.max(0, n - 2))}>`);            // tanda tepi kiri dan kanan
  p.text('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'.repeat(2).slice(0, n));
  p.row('Kiri', 'Rp12.345').hr();
  return p.cut();
}

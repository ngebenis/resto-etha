import { formatRupiah } from '@resto/shared';
import { PdfCol, PdfRow, PdfSection, PdfSpec } from './reports.pdf';

export const REPORT_PDF_TYPES = ['dashboard', 'sales', 'products', 'payments', 'cashiers', 'voids', 'expenses', 'payroll', 'shifts', 'purchasing', 'inventory'] as const;
export type ReportPdfType = (typeof REPORT_PDF_TYPES)[number];

export interface SpecMeta { storeName: string; tz: string; generatedAt: string; generatedBy: string }
type Data = Record<string, unknown>;
const rows = (v: unknown) => (Array.isArray(v) ? (v as PdfRow[]) : []);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as PdfRow) : {});
const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const period = (d: Data) => { const r = obj(d.range) as { from?: string; to?: string }; return r.from && r.to ? (r.from === r.to ? `Tanggal ${fmtDate(r.from)}` : `Periode ${fmtDate(r.from)} s.d. ${fmtDate(r.to)}`) : ''; };
const m = (key: string, header: string, weight?: number): PdfCol => ({ key, header, type: 'money', weight });
const i = (key: string, header: string, weight?: number): PdfCol => ({ key, header, type: 'int', weight });
const t = (key: string, header: string, weight?: number): PdfCol => ({ key, header, type: 'text', weight });
const dtc = (key: string, header: string): PdfCol => ({ key, header, type: 'datetime' });
const dc = (key: string, header: string): PdfCol => ({ key, header, type: 'date' });

const KPI_NOTE = 'Penjualan dihitung menurut tanggal order dibayar (zona waktu toko). Bersih = total ditagih - refund. Angka ini BUKAN laba (HPP/stok terpakai belum dihitung). Definisi lengkap: docs/expenses-reports.md.';

/** Susun isi PDF dari hasil ReportsService yang sama dengan layar laporan. */
export function buildReportSpec(type: ReportPdfType, d: Data, meta: SpecMeta, opt: { by?: 'product' | 'category' } = {}): PdfSpec {
  const base = { storeName: meta.storeName, generatedAt: meta.generatedAt, generatedBy: meta.generatedBy, tz: meta.tz };
  const notes: string[] = [KPI_NOTE];
  const sections: PdfSection[] = [];
  let title = '';
  let per = period(d);

  switch (type) {
    case 'dashboard': {
      title = 'Ringkasan Harian';
      const s = obj(d.sales); const l = obj(d.live); const e = obj(d.expenses);
      per = `Tanggal ${fmtDate(String(d.date))}`;
      sections.push({ title: 'Ringkasan', cols: [t('label', 'Keterangan', 3), t('value', 'Nilai', 2)], rows: [
        { label: 'Order lunas', value: String(s.orders) }, { label: 'Kotor', value: money(s.gross) }, { label: 'Diskon', value: money(s.discount) },
        { label: 'Service', value: money(s.service) }, { label: 'Pajak', value: money(s.tax) }, { label: 'Total ditagih', value: money(s.total) },
        { label: 'Refund', value: money(s.refunds) }, { label: 'Penjualan bersih', value: money(s.net) }, { label: 'Rata-rata per order', value: money(s.averageTicket) },
        { label: 'Pengeluaran disetujui', value: `${money(e.total)} (${e.count} catatan)` },
        { label: 'Order aktif', value: String(l.activeOrders) }, { label: 'Meja terisi', value: `${l.tablesOccupied} dari ${l.tablesTotal}` },
        { label: 'Pengeluaran menunggu persetujuan', value: String(l.pendingExpenseApprovals) }, { label: 'Bahan di bawah stok minimum', value: String(l.lowStockItems) },
      ] });
      sections.push({ title: 'Metode pembayaran', cols: [{ key: 'method', header: 'Metode', type: 'method' }, i('count', 'Transaksi'), m('amount', 'Diterima'), m('refunds', 'Refund'), m('net', 'Bersih')], rows: rows(d.payments) });
      break;
    }
    case 'sales':
      title = 'Laporan Penjualan';
      sections.push({ cols: [dc('date', 'Tanggal'), i('orders', 'Order'), m('gross', 'Kotor'), m('discount', 'Diskon'), m('service', 'Service'), m('tax', 'Pajak'), m('total', 'Total'), m('refunds', 'Refund'), m('net', 'Bersih')], rows: rows(d.rows), totals: obj(d.totals) });
      break;
    case 'products': {
      const cat = opt.by === 'category';
      title = cat ? 'Laporan Penjualan per Kategori' : 'Laporan Penjualan per Produk';
      sections.push({ cols: [t(cat ? 'category' : 'name', cat ? 'Kategori' : 'Produk', 2.4), ...(cat ? [] : [t('category', 'Kategori')]), i('quantity', 'Terjual'), m('gross', 'Penjualan'), i('refundedQuantity', 'Refund (qty)'), m('refundedValue', 'Refund'), m('net', 'Bersih')], rows: rows(d.rows), totals: obj(d.totals) });
      notes.push('Diskon tingkat order tidak dialokasikan ke item; angka per produk adalah harga item sebelum diskon order.');
      break;
    }
    case 'payments': {
      title = 'Laporan Metode Pembayaran';
      sections.push({ cols: [{ key: 'method', header: 'Metode', type: 'method' }, i('count', 'Transaksi'), m('amount', 'Diterima'), m('refunds', 'Refund'), m('net', 'Bersih')], rows: rows(d.rows), totals: obj(d.totals) });
      const rc = obj(d.reconciliation);
      sections.push({ title: 'Rekonsiliasi', cols: [t('label', 'Keterangan', 3), m('value', 'Nilai', 2)], rows: [
        { label: 'Total order lunas', value: rc.ordersTotal }, { label: 'Total pembayaran terverifikasi', value: rc.paymentsTotal }, { label: 'Selisih', value: rc.difference }] });
      break;
    }
    case 'cashiers':
      title = 'Laporan Transaksi per Kasir';
      sections.push({ cols: [t('name', 'Kasir', 2.4), i('orders', 'Order'), m('cash', 'Tunai'), m('qris', 'QRIS'), m('total', 'Total')], rows: rows(d.rows) });
      break;
    case 'voids': {
      title = 'Laporan Pembatalan dan Refund';
      const tot = obj(d.totals);
      sections.push({ title: 'Ringkasan', cols: [t('label', 'Keterangan', 3), t('value', 'Nilai', 2)], rows: [
        { label: 'Order dibatalkan', value: String(tot.cancelledOrders) }, { label: 'Item dibatalkan', value: String(tot.cancelledItems) }, { label: 'Jumlah refund', value: String(tot.refunds) }, { label: 'Nilai refund', value: money(tot.refundAmount) }] });
      sections.push({ title: 'Order dibatalkan', cols: [t('orderNo', 'No.'), i('tableNumber', 'Meja'), dtc('at', 'Waktu'), t('reason', 'Alasan', 2.4), t('byName', 'Oleh')], rows: rows(d.cancelledOrders) });
      sections.push({ title: 'Item dibatalkan', cols: [t('orderNo', 'Order'), t('name', 'Item', 2), i('quantity', 'Qty'), m('value', 'Nilai'), t('reason', 'Alasan', 2), t('byName', 'Oleh'), dtc('at', 'Waktu')], rows: rows(d.cancelledItems) });
      sections.push({ title: 'Refund', cols: [t('orderNo', 'Order'), { key: 'method', header: 'Metode', type: 'method' }, m('amount', 'Nilai'), t('reason', 'Alasan', 2), t('byName', 'Oleh'), dtc('at', 'Waktu')], rows: rows(d.refunds) });
      if (d.note) notes.push(String(d.note));
      break;
    }
    case 'expenses':
      title = 'Laporan Pengeluaran';
      sections.push({ cols: [t('category', 'Kategori', 2.4), i('count', 'Jumlah'), m('drawer', 'Dari laci'), m('other', 'Sumber lain'), m('amount', 'Total')], rows: rows(d.rows), totals: obj(d.totals) });
      if (rows(d.excluded).length) sections.push({ title: 'Tidak dihitung', cols: [t('status', 'Status', 2), i('count', 'Jumlah'), m('amount', 'Nilai')], rows: rows(d.excluded) });
      if (d.note) notes.push(String(d.note));
      break;
    case 'payroll':
      title = 'Laporan Gaji (Rahasia)';
      sections.push({ cols: [t('name', 'Karyawan', 2), i('days', 'Hari'), m('wage', 'Upah'), m('meal', 'U. makan'), m('dailyBonus', 'Bonus harian'), m('weekend', 'Bonus Sab/Min'), m('extra', 'Bonus ekstra'), m('total', 'Total'), m('paid', 'Dibayar'), m('unpaid', 'Belum dibayar')], rows: rows(d.rows), totals: obj(d.totals) });
      { const p = obj(d.payoutsByPaidDate); sections.push({ title: 'Kas keluar untuk upah (menurut tanggal bayar)', cols: [t('label', 'Sumber', 3), m('value', 'Nilai', 2)], rows: [{ label: 'Dari laci', value: p.fromDrawer }, { label: 'Dari sumber lain', value: p.fromOther }] }); }
      if (d.note) notes.push(String(d.note));
      notes.push('Dokumen ini memuat data gaji. Batasi penyebarannya.');
      break;
    case 'shifts':
      title = 'Laporan Tutup Shift dan Selisih Kas';
      sections.push({ cols: [t('cashierName', 'Kasir', 1.6), dtc('closedAt', 'Ditutup'), m('opening', 'Awal'), m('cashSales', 'Penj. tunai'), m('cashRefunds', 'Refund'), m('cashExpenses', 'Pengeluaran'), m('cashPayroll', 'Upah laci'), m('expected', 'Seharusnya'), m('counted', 'Dihitung'), m('difference', 'Selisih'), t('differenceReason', 'Alasan', 2)], rows: rows(d.rows), totals: obj(d.totals) });
      if (Number(d.openShifts) > 0) notes.push(`${d.openShifts} shift masih terbuka dan belum masuk laporan ini.`);
      break;
    case 'purchasing':
      title = 'Laporan Pembelian Supplier';
      sections.push({ cols: [t('supplier', 'Supplier', 2.4), i('orders', 'PO'), i('cancelled', 'Batal'), m('ordered', 'Dipesan'), m('received', 'Diterima')], rows: rows(d.rows), totals: obj(d.totals) });
      if (d.note) notes.push(String(d.note));
      break;
    case 'inventory':
      title = 'Laporan Stok';
      sections.push({ title: 'Posisi stok saat ini', cols: [t('name', 'Bahan', 2.4), { key: 'quantity', header: 'Stok', type: 'int' }, t('unit', 'Satuan'), { key: 'minStock', header: 'Minimum', type: 'int' }, { key: 'low', header: 'Di bawah minimum', type: 'bool' }], rows: rows(d.stock) });
      sections.push({ title: 'Pergerakan pada periode', cols: [t('name', 'Bahan', 2.4), t('unit', 'Satuan'), { key: 'received', header: 'Diterima', type: 'int' }, { key: 'waste', header: 'Terbuang', type: 'int' }, { key: 'adjustments', header: 'Penyesuaian', type: 'int' }], rows: rows(d.movements) });
      if (d.note) notes.push(String(d.note));
      break;
  }
  return { ...base, title, period: per, sections, notes };
}

function money(v: unknown) { return formatRupiah(Number(v ?? 0)); }

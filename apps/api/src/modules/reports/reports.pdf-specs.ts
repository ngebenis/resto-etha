import { PdfCol, PdfRow, PdfSection, PdfSpec } from './reports.pdf';

export const REPORT_PDF_TYPES = ['dashboard', 'sales', 'products', 'payments', 'cashiers', 'voids', 'expenses', 'payroll', 'shifts', 'cashflow', 'bank', 'qrismatch', 'consignment', 'purchasing', 'inventory', 'cogs'] as const;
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
      const mr = (label: string, v: unknown): PdfRow => ({ label, value: v, value$t: 'money' });
      const ir = (label: string, v: unknown): PdfRow => ({ label, value: v, value$t: 'int' });
      sections.push({ title: 'Ringkasan', cols: [t('label', 'Keterangan', 3), t('value', 'Nilai', 2)], rows: [
        ir('Order lunas', s.orders), mr('Kotor', s.gross), mr('Diskon', s.discount), mr('Service', s.service), mr('Pajak', s.tax), mr('Total ditagih', s.total),
        mr('Refund', s.refunds), mr('Penjualan bersih', s.net), mr('Rata-rata per order', s.averageTicket),
        mr('Pengeluaran disetujui', e.total), ir('Jumlah catatan pengeluaran disetujui', e.count),
        ir('Order aktif', l.activeOrders), ir('Meja terisi', l.tablesOccupied), ir('Total meja aktif', l.tablesTotal),
        ir('Pengeluaran menunggu persetujuan', l.pendingExpenseApprovals), ir('Bahan di bawah stok minimum', l.lowStockItems),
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
        { label: 'Order dibatalkan', value: tot.cancelledOrders, value$t: 'int' }, { label: 'Item dibatalkan', value: tot.cancelledItems, value$t: 'int' }, { label: 'Jumlah refund', value: tot.refunds, value$t: 'int' }, { label: 'Nilai refund', value: tot.refundAmount, value$t: 'money' }] });
      sections.push({ title: 'Order dibatalkan', cols: [t('orderNo', 'No.'), i('tableNumber', 'Meja'), dtc('at', 'Waktu'), t('reason', 'Alasan', 2.4), t('byName', 'Oleh')], rows: rows(d.cancelledOrders) });
      sections.push({ title: 'Item dibatalkan', cols: [t('orderNo', 'Order'), t('name', 'Item', 2), i('quantity', 'Qty'), m('value', 'Nilai'), t('reason', 'Alasan', 2), t('byName', 'Oleh'), dtc('at', 'Waktu')], rows: rows(d.cancelledItems) });
      sections.push({ title: 'Refund', cols: [t('orderNo', 'Order'), { key: 'method', header: 'Metode', type: 'method' }, m('amount', 'Nilai'), t('reason', 'Alasan', 2), t('byName', 'Oleh'), dtc('at', 'Waktu')], rows: rows(d.refunds) });
      if (d.note) notes.push(String(d.note));
      break;
    }
    case 'expenses':
      title = 'Laporan Pengeluaran';
      sections.push({ title: 'Ringkasan per kelompok', cols: [t('label', 'Kelompok', 2), t('detail', 'Rincian', 3.4), m('amount', 'Total')], rows: rows(d.groups), totals: { amount: d.groupsTotal as number } });
      sections.push({ title: 'Per kategori (uang keluar)', cols: [t('groupLabel', 'Kelompok', 1.8), t('category', 'Kategori', 2.4), i('count', 'Jumlah'), m('drawer', 'Dari laci'), m('other', 'Sumber lain'), m('amount', 'Total')], rows: rows(d.rows), totals: obj(d.totals) });
      if (rows(d.nonCash).length) sections.push({ title: 'Biaya tanpa uang keluar (tidak masuk total di atas)', cols: [t('kind', 'Jenis', 2.4), i('count', 'Catatan'), i('quantity', 'Porsi/unit'), m('amount', 'Nilai')], rows: rows(d.nonCash).map((r) => ({ ...r, kind: ({ EMPLOYEE_MEAL: 'Makan karyawan', FREE_CHARGE: 'Makanan free charge', FOOD_WASTE: 'Bahan/makanan terbuang' } as Record<string, string>)[String(r.kind)] ?? r.kind })) });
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
      sections.push({ cols: [t('cashierName', 'Kasir', 1.6), dtc('closedAt', 'Ditutup'), m('opening', 'Awal'), m('cashSales', 'Penj. tunai'), m('cashIn', 'Cash-in'), m('cashRefunds', 'Refund'), m('cashExpenses', 'Pengeluaran'), m('cashPayroll', 'Upah laci'), m('cashConsignment', 'Titipan'), m('cashOut', 'Setor/tarik owner'), m('expected', 'Seharusnya'), m('counted', 'Dihitung'), m('difference', 'Selisih'), t('differenceReason', 'Alasan', 2)], rows: rows(d.rows), totals: obj(d.totals) });
      if (Number(d.openShifts) > 0) notes.push(`${d.openShifts} shift masih terbuka dan belum masuk laporan ini.`);
      break;
    case 'cashflow': {
      title = 'Laporan Arus Kas Laci';
      sections.push({ title: 'Ringkasan masuk dan keluar', cols: [t('group', 'Arah'), t('label', 'Keterangan', 3), m('amount', 'Nilai')], rows: rows(d.summary) });
      const tt = obj(d.totals);
      sections.push({ title: 'Rekonsiliasi kas', cols: [t('label', 'Keterangan', 3), m('value', 'Nilai')], rows: [
        { label: 'Saldo seharusnya (sistem)', value: tt.expected }, { label: 'Uang fisik dihitung saat tutup shift', value: tt.counted }, { label: 'Selisih (fisik - seharusnya)', value: tt.difference }] });
      sections.push({ title: 'Rincian uang masuk laci (cash-in)', cols: [dc('date', 'Tanggal'), t('kind', 'Jenis'), t('description', 'Keterangan', 2.4), t('bankAccount', 'Rekening', 1.4), m('amount', 'Nilai'), t('recordedBy', 'Pencatat')], rows: rows(d.movements).map((r) => ({ ...r, kind: ({ ATM_WITHDRAWAL: 'Tarik ATM', OWNER_CAPITAL: 'Modal owner', OTHER_IN: 'Lainnya' } as Record<string, string>)[String(r.kind)] ?? r.kind })) });
      if (d.note) notes.push(String(d.note));
      break;
    }
    case 'consignment': {
      title = 'Laporan Titipan (Krupuk dll.)';
      sections.push({ title: 'Saldo per penitip', cols: [t('vendor', 'Penitip', 2), m('opening', 'Saldo awal'), m('received', 'QRIS diterima'), m('paid', 'Tunai dibayar'), m('closing', 'Saldo akhir (utang)')], rows: rows(d.rows), totals: obj(d.totals) });
      sections.push({ title: 'Rincian catatan', cols: [dc('date', 'Tanggal'), t('vendor', 'Penitip', 1.6), t('kind', 'Jenis'), m('amount', 'Nilai'), t('reference', 'Bukti QRIS', 1.6), t('note', 'Catatan', 2), t('recordedBy', 'Pencatat')], rows: rows(d.entries).map((r) => ({ ...r, kind: r.kind === 'QRIS_RECEIVED' ? 'QRIS diterima' : 'Tunai dibayar' })) });
      if (d.note) notes.push(String(d.note));
      break;
    }
    case 'qrismatch': {
      title = 'Rekonsiliasi QRIS per Transaksi';
      const tt = obj(d.totals);
      sections.push({ title: 'Ringkasan', cols: [t('label', 'Keterangan', 3), i('count', 'Jumlah'), m('amount', 'Nilai')], rows: [
        { label: 'Cocok dengan mutasi bank', count: tt.matched, amount: tt.matchedAmount }, { label: 'Pembayaran belum masuk rekening', count: tt.unmatchedPos, amount: tt.unmatchedPosAmount }, { label: 'Masuk rekening tanpa pembayaran/titipan', count: tt.bankOnly, amount: tt.bankOnlyAmount }] });
      sections.push({ title: 'Rincian', cols: [t('status', 'Status', 1.8), dc('date', 'Tgl bayar'), t('label', 'Transaksi', 1.6), m('amount', 'Nilai'), t('reference', 'Referensi'), dc('bankDate', 'Tgl bank'), t('bankDescription', 'Mutasi bank', 2.2), t('by', 'Cara cocok')], rows: rows(d.rows) });
      if (d.note) notes.push(String(d.note));
      notes.push('Memuat data keuangan; batasi penyebarannya.');
      break;
    }
    case 'bank': {
      title = 'Laporan Rekening Bank';
      sections.push({ cols: [t('account', 'Rekening', 1.6), m('opening', 'Saldo awal'), m('qris', 'QRIS masuk'), m('otherIn', 'Masuk lain'), m('atm', 'Tarik ATM'), m('fee', 'Biaya bank'), m('otherOut', 'Keluar lain'), m('closing', 'Saldo akhir (buku)'), dc('lastStatementDate', 'Tgl cek bank'), m('lastStatement', 'Saldo bank'), m('lastDifference', 'Selisih')], rows: rows(d.rows), totals: obj(d.totals) });
      sections.push({ title: 'Pembanding QRIS', cols: [t('label', 'Keterangan', 3), m('amount', 'Nilai')], rows: rows(d.qrisCheck) });
      sections.push({ title: 'Pembanding setor tunai ke rekening', cols: [t('label', 'Keterangan', 3), m('amount', 'Nilai')], rows: rows(d.depositCheck) });
      sections.push({ title: 'Pembanding tarik tunai ATM', cols: [t('label', 'Keterangan', 3), m('amount', 'Nilai')], rows: rows(d.atmCheck) });
      if (d.note) notes.push(String(d.note));
      notes.push('Memuat data keuangan; batasi penyebarannya.');
      break;
    }
    case 'purchasing':
      title = 'Laporan Pembelian Supplier';
      sections.push({ cols: [t('supplier', 'Supplier', 2.4), i('orders', 'PO'), i('cancelled', 'Batal'), m('ordered', 'Dipesan'), m('received', 'Diterima')], rows: rows(d.rows), totals: obj(d.totals) });
      if (d.note) notes.push(String(d.note));
      break;
    case 'cogs': {
      title = 'Laporan HPP Bahan & Nilai Stok';
      notes.length = 0; notes.push('Penjualan bersih mengikuti laporan produk (menurut tanggal order dibayar). Nilai stok adalah posisi saat laporan dibuat.');
      const prow = rows(d.rows).map((x) => ({ ...x, pct: x.marginPct === null || x.marginPct === undefined ? '-' : `${String(x.marginPct).replace('.', ',')}%`, status: x.complete ? 'Lengkap' : 'Belum lengkap' }));
      sections.push({ title: 'HPP dan laba kotor bahan per produk', cols: [t('name', 'Produk', 2.4), t('category', 'Kategori'), i('quantity', 'Terjual'), m('net', 'Penjualan bersih'), m('cost', 'HPP bahan'), m('margin', 'Laba kotor'), t('pct', 'Margin'), t('status', 'HPP')], rows: prow, totals: obj(d.totals) });
      if (rows(d.losses).length) sections.push({ title: 'Kerugian stok pada periode (terbuang, koreksi, opname)', cols: [t('name', 'Bahan', 2.4), t('kind', 'Jenis'), { key: 'quantity', header: 'Jumlah', type: 'int' }, t('unit', 'Satuan'), m('value', 'Nilai')], rows: rows(d.losses) });
      const stk = obj(d.stock);
      if (rows(stk.rows).length) sections.push({ title: `Nilai stok saat ini (${stk.method === 'FIFO' ? 'FIFO' : 'rata-rata bergerak'})`, cols: [t('name', 'Bahan', 2.4), { key: 'quantity', header: 'Stok', type: 'int' }, t('baseUnit', 'Satuan'), m('avgCost', 'Rata-rata/satuan'), m('value', 'Nilai'), { key: 'costMissing', header: 'Harga belum diisi', type: 'bool' }], rows: rows(stk.rows), totals: { value: obj(stk.totals).value } });
      if (d.note) notes.push(String(d.note));
      if (stk.note) notes.push(String(stk.note));
      break;
    }
    case 'inventory':
      title = 'Laporan Stok';
      sections.push({ title: 'Posisi stok saat ini', cols: [t('name', 'Bahan', 2.4), { key: 'quantity', header: 'Stok', type: 'int' }, t('unit', 'Satuan'), { key: 'minStock', header: 'Minimum', type: 'int' }, { key: 'low', header: 'Di bawah minimum', type: 'bool' }], rows: rows(d.stock) });
      sections.push({ title: 'Pergerakan pada periode', cols: [t('name', 'Bahan', 2.4), t('unit', 'Satuan'), { key: 'received', header: 'Diterima', type: 'int' }, { key: 'waste', header: 'Terbuang', type: 'int' }, { key: 'adjustments', header: 'Penyesuaian', type: 'int' }], rows: rows(d.movements) });
      if (d.note) notes.push(String(d.note));
      break;
  }
  return { ...base, title, period: per, sections, notes };
}



type Payslip = { range: { from: string; to: string }; employee: { name: string; position: string | null }; days: PdfRow[]; extras: PdfRow[]; payouts: PdfRow[]; summary: PdfRow[] };
/** Slip gaji satu karyawan. Rahasia: hanya untuk karyawan bersangkutan dan pengelola. */
export function buildPayslipSpec(d: Payslip, meta: SpecMeta): PdfSpec {
  const kindLabel = (k: unknown) => (k === 'WEEKEND' ? 'Bonus Sabtu/Minggu' : 'Bonus ekstra');
  const sections: PdfSection[] = [
    { title: `${d.employee.name}${d.employee.position ? ` (${d.employee.position})` : ''}`, cols: [t('label', 'Komponen', 3), { key: 'value', header: 'Nilai', type: 'money', weight: 2 }], rows: d.summary.map((r) => ({ label: r.label, value: r.value, value$t: r.kind as string })) },
    { title: 'Rincian harian', cols: [dc('date', 'Tanggal'), t('dayType', 'Hari'), m('wage', 'Upah'), m('meal', 'U. makan'), m('dailyBonus', 'Bonus'), t('note', 'Catatan', 2), t('paid', 'Status')], rows: d.days.map((r) => ({ ...r, dayType: r.dayType === 'HALF' ? 'Setengah' : 'Penuh' })), emptyText: 'Tidak ada hari kerja pada periode ini.' },
  ];
  if (d.extras.length) sections.push({ title: 'Bonus tambahan', cols: [dc('date', 'Tanggal'), t('kind', 'Jenis', 1.4), t('description', 'Keterangan', 2.4), m('amount', 'Nilai'), t('paid', 'Status')], rows: d.extras.map((r) => ({ ...r, kind: kindLabel(r.kind) })) });
  if (d.payouts.length) sections.push({ title: 'Pembayaran pada periode', cols: [dc('paidDate', 'Tanggal bayar'), m('amount', 'Nilai'), t('source', 'Sumber')], rows: d.payouts.map((r) => ({ ...r, source: r.source === 'CASH_DRAWER' ? 'Kas laci' : 'Sumber lain' })) });
  return { title: 'Slip Gaji (Rahasia)', storeName: meta.storeName, period: `Periode ${fmtDate(d.range.from)} s.d. ${fmtDate(d.range.to)}`, generatedAt: meta.generatedAt, generatedBy: meta.generatedBy, tz: meta.tz, sections,
    notes: ['Dihitung menurut tanggal kerja. Setengah hari = upah penuh, uang makan 1x. Tidak ada lembur dan tidak ada kasbon.', 'Dokumen ini memuat data gaji. Batasi penyebarannya.'] };
}

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { formatRupiah } from '@resto/shared';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';

type Row = Record<string, string | number | boolean | null>;
interface Rep { range?: { from: string; to: string }; rows?: Row[]; totals?: Row; note?: string; [k: string]: unknown }

import { EXPORT_MIME, ExportFormat, saveFile } from '../lib/saveFile';

const TABS = [
  ['dashboard', 'Ringkasan'], ['sales', 'Penjualan'], ['products', 'Produk'], ['payments', 'Pembayaran'], ['cashiers', 'Kasir'],
  ['voids', 'Batal & refund'], ['expenses', 'Pengeluaran'], ['payroll', 'Gaji'], ['shifts', 'Shift'],
] as const;
type Tab = (typeof TABS)[number][0];

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const rp = (v: unknown) => formatRupiah(Number(v));
const dt = (v: unknown) => (v ? new Date(String(v)).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' }) : '—');

type Col = [string, string, ((v: unknown, r: Row) => ReactNode)?];
function Table({ cols, rows, foot }: { cols: Col[]; rows: Row[]; foot?: Row }) {
  if (!rows.length) return <p className="p-3 text-slate-500">Tidak ada data pada periode ini.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr className="border-b border-slate-200 text-slate-600">{cols.map(([k, h]) => <th key={k} className="p-2 font-semibold">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-slate-100">{cols.map(([k, , f]) => <td key={k} className="p-2 tabular-nums">{f ? f(r[k], r) : String(r[k] ?? '')}</td>)}</tr>)}</tbody>
        {foot && <tfoot><tr className="font-bold">{cols.map(([k, , f], i) => <td key={k} className="p-2 tabular-nums">{i === 0 ? 'Total' : foot[k] !== undefined ? (f ? f(foot[k], foot) : String(foot[k])) : ''}</td>)}</tr></tfoot>}
      </table>
    </div>
  );
}
const Stat = ({ label, value, sub }: { label: string; value: string; sub?: string }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-3"><div className="text-sm text-slate-600">{label}</div><div className="text-2xl font-bold tabular-nums">{value}</div>{sub && <div className="text-xs text-slate-500">{sub}</div>}</div>
);

export function ReportsModal({ onClose }: { onClose: () => void }) {
  const { fail, tick, can } = useApp();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [from, setFrom] = useState(shift(today(), -6));
  const [to, setTo] = useState(today());
  const [by, setBy] = useState<'product' | 'category'>('product');
  const [data, setData] = useState<Rep | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = tab === 'dashboard' ? `?date=${to}` : `?from=${from}&to=${to}${tab === 'products' ? `&by=${by}` : ''}`;
      setData(await api.get<Rep>(`/reports/${tab}${q}`));
    } catch (e) { setData(null); fail(e); } finally { setLoading(false); }
  }, [tab, from, to, by, fail]);
  useEffect(() => { void load(); }, [load, tick]);

  const exportFile = async (fmt: ExportFormat) => {
    setExporting(fmt);
    try {
      const q = tab === 'dashboard' ? `?date=${to}` : `?from=${from}&to=${to}${tab === 'products' ? `&by=${by}` : ''}`;
      const r = await api.get<{ filename: string; dataBase64: string }>(`/reports/${tab}/${fmt}${q}`);
      await saveFile(r.filename, r.dataBase64, EXPORT_MIME[fmt]);
    } catch (e) {
      if (e instanceof Error && /cancel|dismiss/i.test(e.message)) return; // pengguna menutup lembar Bagikan
      fail(e);
    } finally { setExporting(null); }
  };

  const slip = async (employeeId: string) => {
    setExporting(`slip-${employeeId}`);
    try {
      const r = await api.get<{ filename: string; dataBase64: string }>(`/reports/payroll/slip?employeeId=${employeeId}&from=${from}&to=${to}`);
      await saveFile(r.filename, r.dataBase64, EXPORT_MIME.pdf);
    } catch (e) {
      if (e instanceof Error && /cancel|dismiss/i.test(e.message)) return;
      fail(e);
    } finally { setExporting(null); }
  };

  const rows = (data?.rows ?? []) as Row[];
  return (
    <Modal title="Laporan" onClose={onClose} wide>
      <div className="mb-3 flex flex-wrap gap-2" role="tablist">
        {TABS.filter(([k]) => k !== 'payroll' || can('hr.view')).map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={`btn !min-h-10 text-sm ${tab === k ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {tab !== 'dashboard' && <><label htmlFor="rp-from">Dari</label><input id="rp-from" type="date" className="rounded-lg border border-slate-300 p-2" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></>}
        <label htmlFor="rp-to">{tab === 'dashboard' ? 'Tanggal' : 'Sampai'}</label>
        <input id="rp-to" type="date" className="rounded-lg border border-slate-300 p-2" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} />
        {tab === 'products' && <select aria-label="Kelompokkan" className="rounded-lg border border-slate-300 p-2" value={by} onChange={(e) => setBy(e.target.value as 'product' | 'category')}><option value="product">Per produk</option><option value="category">Per kategori</option></select>}
        {loading && <span className="text-slate-500">Memuat…</span>}
        <span className="ml-auto flex items-center gap-2">
          <span className="text-slate-500">Ekspor</span>
          {(['pdf', 'xlsx', 'csv'] as const).map((f) => <button key={f} className="btn btn-ghost !min-h-10 text-sm" disabled={exporting !== null || !data} onClick={() => void exportFile(f)}>{exporting === f ? 'Menyiapkan…' : f === 'xlsx' ? 'Excel' : f.toUpperCase()}</button>)}
        </span>
      </div>
      <p className="mb-3 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
        Penjualan dihitung menurut tanggal order <strong>dibayar</strong> (zona waktu toko). Bersih = total ditagih − refund. Angka ini <strong>bukan laba</strong> (HPP/stok terpakai belum dihitung).
      </p>

      {!data ? <p className="p-3 text-slate-500">{loading ? 'Memuat…' : 'Data tidak tersedia.'}</p> : (
        <div>
          {tab === 'dashboard' && <Dashboard d={data} />}
          {tab === 'sales' && <Table rows={rows} foot={data.totals} cols={[['date', 'Tanggal'], ['orders', 'Order'], ['gross', 'Kotor', rp], ['discount', 'Diskon', rp], ['service', 'Service', rp], ['tax', 'Pajak', rp], ['total', 'Total', rp], ['refunds', 'Refund', rp], ['net', 'Bersih', rp]]} />}
          {tab === 'products' && <Table rows={rows} foot={data.totals} cols={[[by === 'category' ? 'category' : 'name', by === 'category' ? 'Kategori' : 'Produk'], ...(by === 'product' ? [['category', 'Kategori'] as Col] : []), ['quantity', 'Terjual'], ['gross', 'Penjualan', rp], ['refundedQuantity', 'Refund (qty)'], ['refundedValue', 'Refund', rp], ['net', 'Bersih', rp]]} />}
          {tab === 'payments' && <>
            <Table rows={rows} foot={data.totals} cols={[['method', 'Metode', (v) => (v === 'CASH' ? 'Tunai' : v === 'QRIS_STATIC' ? 'QRIS statis' : String(v))], ['count', 'Transaksi'], ['amount', 'Diterima', rp], ['refunds', 'Refund', rp], ['net', 'Bersih', rp]]} />
            {data.reconciliation != null && <p className="mt-2 text-sm text-slate-600">Rekonsiliasi: total order {rp((data.reconciliation as Row).ordersTotal)} − pembayaran terverifikasi {rp((data.reconciliation as Row).paymentsTotal)} = selisih <strong>{rp((data.reconciliation as Row).difference)}</strong></p>}
          </>}
          {tab === 'cashiers' && <Table rows={rows} cols={[['name', 'Kasir'], ['orders', 'Order'], ['cash', 'Tunai', rp], ['qris', 'QRIS', rp], ['total', 'Total', rp]]} />}
          {tab === 'voids' && <Voids d={data} />}
          {tab === 'expenses' && <>
            <Table rows={rows} foot={data.totals} cols={[['category', 'Kategori'], ['count', 'Jumlah'], ['drawer', 'Dari laci', rp], ['other', 'Sumber lain', rp], ['amount', 'Total', rp]]} />
            <p className="mt-2 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'payroll' && <>
            <Table rows={rows} foot={data.totals} cols={[['name', 'Karyawan'], ['days', 'Hari'], ['wage', 'Upah', rp], ['meal', 'Uang makan', rp], ['dailyBonus', 'Bonus harian', rp], ['weekend', 'Bonus Sabtu/Minggu', rp], ['extra', 'Bonus ekstra', rp], ['total', 'Total', rp], ['paid', 'Dibayar', rp], ['unpaid', 'Belum dibayar', rp], ['employeeId', 'Slip', (v) => <button className="btn btn-ghost !min-h-9 text-xs" disabled={exporting !== null} onClick={() => void slip(String(v))}>{exporting === `slip-${String(v)}` ? 'Menyiapkan…' : 'Slip PDF'}</button>]]} />
            {data.payoutsByPaidDate != null && <p className="mt-2 text-sm text-slate-600">Kas keluar untuk upah pada periode ini (menurut tanggal bayar): laci {rp((data.payoutsByPaidDate as Row).fromDrawer)} · sumber lain {rp((data.payoutsByPaidDate as Row).fromOther)}</p>}
            <p className="mt-1 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'shifts' && <>
            <Table rows={rows} foot={data.totals} cols={[['cashierName', 'Kasir'], ['closedAt', 'Ditutup', dt], ['opening', 'Awal', rp], ['cashSales', 'Penjualan tunai', rp], ['cashIn', 'Cash-in', rp], ['cashRefunds', 'Refund', rp], ['cashExpenses', 'Pengeluaran', rp], ['cashPayroll', 'Upah dari laci', rp], ['cashConsignment', 'Bayar titipan', rp], ['cashOut', 'Setor/tarik owner', rp], ['expected', 'Seharusnya', rp], ['counted', 'Dihitung', rp], ['difference', 'Selisih', rp], ['differenceReason', 'Alasan']]} />
            {Number(data.openShifts) > 0 && <p className="mt-2 text-sm text-amber-800">{String(data.openShifts)} shift masih terbuka (belum masuk laporan ini).</p>}
          </>}
        </div>
      )}
    </Modal>
  );
}

function Dashboard({ d }: { d: Rep }) {
  const s = d.sales as unknown as Row; const l = d.live as unknown as Row; const e = d.expenses as unknown as Row; const pay = (d.payments ?? []) as unknown as Row[];
  return (
    <div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Penjualan bersih" value={rp(s.net)} sub={`Total ditagih ${rp(s.total)} · refund ${rp(s.refunds)}`} />
        <Stat label="Order lunas" value={String(s.orders)} sub={`Rata-rata ${rp(s.averageTicket)}`} />
        <Stat label="Pengeluaran" value={rp(e.total)} sub={`${e.count} catatan disetujui`} />
        <Stat label="Order aktif" value={String(l.activeOrders)} sub={`Meja terisi ${l.tablesOccupied}/${l.tablesTotal}`} />
      </div>
      <h3 className="mb-1 mt-4 font-semibold">Metode pembayaran</h3>
      <Table rows={pay} cols={[['method', 'Metode', (v) => (v === 'CASH' ? 'Tunai' : v === 'QRIS_STATIC' ? 'QRIS statis' : String(v))], ['count', 'Transaksi'], ['amount', 'Diterima', rp], ['net', 'Bersih', rp]]} />
      {Number(l.pendingExpenseApprovals) > 0 && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-2 text-amber-900">{String(l.pendingExpenseApprovals)} pengeluaran menunggu persetujuan.</p>}
      {Number(l.lowStockItems) > 0 && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-red-800">⚠ {String(l.lowStockItems)} bahan di bawah stok minimum.</p>}
    </div>
  );
}

function Voids({ d }: { d: Rep }) {
  const t = d.totals as Row;
  const co = (d.cancelledOrders ?? []) as Row[]; const ci = (d.cancelledItems ?? []) as Row[]; const rf = (d.refunds ?? []) as Row[];
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">{String(t.cancelledOrders)} order batal · {String(t.cancelledItems)} item batal · {String(t.refunds)} refund senilai <strong>{rp(t.refundAmount)}</strong></p>
      <section><h3 className="font-semibold">Order dibatalkan</h3><Table rows={co} cols={[['orderNo', 'No.'], ['tableNumber', 'Meja'], ['at', 'Waktu', dt], ['reason', 'Alasan'], ['byName', 'Oleh']]} /></section>
      <section><h3 className="font-semibold">Item dibatalkan</h3><Table rows={ci} cols={[['orderNo', 'Order'], ['name', 'Item'], ['quantity', 'Qty'], ['value', 'Nilai', rp], ['reason', 'Alasan'], ['byName', 'Oleh'], ['at', 'Waktu', dt]]} /></section>
      <section><h3 className="font-semibold">Refund</h3><Table rows={rf} cols={[['orderNo', 'Order'], ['method', 'Metode'], ['amount', 'Nilai', rp], ['reason', 'Alasan'], ['byName', 'Oleh'], ['at', 'Waktu', dt]]} /></section>
      <p className="text-xs text-slate-500">{String(d.note)}</p>
    </div>
  );
}

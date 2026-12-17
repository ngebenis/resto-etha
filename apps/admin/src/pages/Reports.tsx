import { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@resto/shared';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

type Row = Record<string, string | number | boolean | null>;
interface Rep { range?: { from: string; to: string }; rows?: Row[]; totals?: Row; note?: string; [k: string]: unknown }

const TABS = [
  ['dashboard', 'Ringkasan'], ['sales', 'Penjualan'], ['products', 'Produk'], ['payments', 'Pembayaran'], ['cashiers', 'Kasir'],
  ['voids', 'Batal & refund'], ['expenses', 'Pengeluaran'], ['payroll', 'Gaji'], ['shifts', 'Shift'], ['cashflow', 'Arus kas laci'], ['bank', 'Rekening'], ['qrismatch', 'Cocok QRIS'], ['consignment', 'Titipan'], ['purchasing', 'Pembelian'], ['inventory', 'Stok'], ['cogs', 'HPP & nilai stok'],
] as const;
type Tab = (typeof TABS)[number][0];

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const rp = (v: unknown) => formatRupiah(Number(v));
function saveBase64(filename: string, b64: string, type = 'application/pdf') {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const dt = (v: unknown) => (v ? new Date(String(v)).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' }) : '—');

type Col = [string, string, ((v: unknown, r: Row) => string)?];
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

export function Reports() {
  const { fail, can } = useApp();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [from, setFrom] = useState(shift(today(), -6));
  const [to, setTo] = useState(today());
  const [by, setBy] = useState<'product' | 'category'>('product');
  const [data, setData] = useState<Rep | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<'pdf' | 'xlsx' | 'csv' | 'slip' | null>(null);
  const [slipEmp, setSlipEmp] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = tab === 'dashboard' ? `?date=${to}` : `?from=${from}&to=${to}${tab === 'products' ? `&by=${by}` : ''}`;
      setData(await api.get<Rep>(`/reports/${tab}${q}`));
    } catch (e) { setData(null); fail(e); } finally { setLoading(false); }
  }, [tab, from, to, by, fail]);
  useEffect(() => { void load(); }, [load]);

  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const exportFile = async (fmt: 'pdf' | 'xlsx' | 'csv') => {
    setExporting(fmt);
    try {
      const q = tab === 'dashboard' ? `?date=${to}` : `?from=${from}&to=${to}${tab === 'products' ? `&by=${by}` : ''}`;
      const r = await api.get<{ filename: string; dataBase64: string }>(`/reports/${tab}/${fmt}${q}`);
      saveBase64(r.filename, r.dataBase64, fmt === 'pdf' ? 'application/pdf' : fmt === 'csv' ? 'text/csv;charset=utf-8' : XLSX_MIME);
    } catch (e) { fail(e); } finally { setExporting(null); }
  };
  const downloadSlip = async () => {
    setExporting('slip');
    try {
      const r = await api.get<{ filename: string; dataBase64: string }>(`/reports/payroll/slip?employeeId=${slipEmp}&from=${from}&to=${to}`);
      saveBase64(r.filename, r.dataBase64, 'application/pdf');
    } catch (e) { fail(e); } finally { setExporting(null); }
  };

  const rows = (data?.rows ?? []) as Row[];
  return (
    <div className="card p-4"><h2 className="mb-3 text-xl font-bold">Laporan</h2>
      <div className="mb-3 flex flex-wrap gap-2" role="tablist">
        {TABS.filter(([k]) => (k !== 'payroll' || can('hr.view')) && ((k !== 'bank' && k !== 'qrismatch') || can('bank.view'))).map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={`btn !min-h-10 text-sm ${tab === k ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {tab !== 'dashboard' && <><label htmlFor="rp-from">Dari</label><input id="rp-from" type="date" className="inp" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></>}
        <label htmlFor="rp-to">{tab === 'dashboard' ? 'Tanggal' : 'Sampai'}</label>
        <input id="rp-to" type="date" className="inp" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} />
        {tab === 'products' && <select aria-label="Kelompokkan" className="inp" value={by} onChange={(e) => setBy(e.target.value as 'product' | 'category')}><option value="product">Per produk</option><option value="category">Per kategori</option></select>}
        {loading && <span className="text-slate-500">Memuat…</span>}
        <span className="ml-auto flex gap-2">
          <button className="btn btn-ghost !min-h-10" disabled={loading || !!exporting || !data} onClick={() => void exportFile('xlsx')}>{exporting === 'xlsx' ? 'Membuat Excel…' : 'Unduh Excel'}</button>
          <button className="btn btn-ghost !min-h-10" disabled={loading || !!exporting || !data} onClick={() => void exportFile('csv')}>{exporting === 'csv' ? 'Membuat CSV…' : 'Unduh CSV'}</button>
          <button className="btn btn-ghost !min-h-10" disabled={loading || !!exporting || !data} onClick={() => void exportFile('pdf')}>{exporting === 'pdf' ? 'Membuat PDF…' : 'Unduh PDF'}</button>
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
            <h3 className="mb-1 font-semibold">Ringkasan per kelompok</h3>
            <Table rows={(data.groups ?? []) as Row[]} foot={{ amount: data.groupsTotal as number }} cols={[['label', 'Kelompok'], ['detail', 'Rincian'], ['amount', 'Total', rp]]} />
            <h3 className="mb-1 mt-4 font-semibold">Per kategori <span className="text-sm font-normal text-slate-500">(uang keluar)</span></h3>
            <Table rows={rows} foot={data.totals} cols={[['groupLabel', 'Kelompok'], ['category', 'Kategori'], ['count', 'Jumlah'], ['drawer', 'Dari laci', rp], ['other', 'Sumber lain', rp], ['amount', 'Total', rp]]} />
            {((data.nonCash ?? []) as Row[]).length > 0 && <>
              <h3 className="mb-1 mt-4 font-semibold">Biaya tanpa uang keluar <span className="text-sm font-normal text-slate-500">(tidak masuk total di atas)</span></h3>
              <Table rows={(data.nonCash ?? []) as Row[]} cols={[['kind', 'Jenis', (v) => ({ EMPLOYEE_MEAL: 'Makan karyawan', FREE_CHARGE: 'Makanan free charge', FOOD_WASTE: 'Bahan/makanan terbuang' } as Record<string, string>)[String(v)] ?? String(v)], ['count', 'Catatan'], ['quantity', 'Porsi/unit'], ['amount', 'Nilai', rp]]} />
            </>}
            <p className="mt-2 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'payroll' && <>
            <Table rows={rows} foot={data.totals} cols={[['name', 'Karyawan'], ['days', 'Hari'], ['wage', 'Upah', rp], ['meal', 'Uang makan', rp], ['dailyBonus', 'Bonus harian', rp], ['weekend', 'Bonus Sabtu/Minggu', rp], ['extra', 'Bonus ekstra', rp], ['total', 'Total', rp], ['paid', 'Dibayar', rp], ['unpaid', 'Belum dibayar', rp]]} />
            {rows.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <select aria-label="Karyawan untuk slip" className="inp" value={slipEmp} onChange={(e) => setSlipEmp(e.target.value)}><option value="">Pilih karyawan…</option>{rows.map((r) => <option key={String(r.employeeId)} value={String(r.employeeId)}>{String(r.name)}</option>)}</select>
              <button className="btn btn-ghost !min-h-10" disabled={!slipEmp || !!exporting} onClick={() => void downloadSlip()}>{exporting === 'slip' ? 'Membuat slip…' : 'Unduh slip gaji (PDF)'}</button>
              <span className="text-slate-500">Periode sesuai tanggal di atas.</span>
            </div>}
            {data.payoutsByPaidDate != null && <p className="mt-2 text-sm text-slate-600">Kas keluar untuk upah pada periode ini (menurut tanggal bayar): laci {rp((data.payoutsByPaidDate as Row).fromDrawer)} · sumber lain {rp((data.payoutsByPaidDate as Row).fromOther)}</p>}
            <p className="mt-1 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'purchasing' && <>
            <Table rows={rows} foot={data.totals} cols={[['supplier', 'Supplier'], ['orders', 'PO'], ['cancelled', 'Batal'], ['ordered', 'Dipesan', rp], ['received', 'Diterima', rp]]} />
            <p className="mt-2 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'inventory' && <>
            <h3 className="mb-1 font-semibold">Posisi stok saat ini</h3>
            <Table rows={(data.stock ?? []) as Row[]} cols={[['name', 'Bahan'], ['quantity', 'Stok'], ['unit', 'Satuan'], ['minStock', 'Minimum'], ['low', 'Status', (v) => (v ? '⚠ Di bawah minimum' : 'Cukup')]]} />
            <h3 className="mb-1 mt-4 font-semibold">Pergerakan pada periode</h3>
            <Table rows={(data.movements ?? []) as Row[]} cols={[['name', 'Bahan'], ['unit', 'Satuan'], ['received', 'Diterima'], ['waste', 'Terbuang'], ['adjustments', 'Penyesuaian']]} />
            <p className="mt-2 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'cogs' && <>
            <p className="mb-2 rounded-lg bg-slate-50 p-2 text-sm text-slate-700">Metode valuasi saat ini: <strong>{data.method === 'FIFO' ? 'FIFO' : 'Rata-rata bergerak'}</strong>. {Number((data.totals as Row)?.productsIncomplete) > 0 && <span className="font-semibold text-amber-800">{String((data.totals as Row).productsIncomplete)} produk HPP-nya belum lengkap (bahan tanpa harga atau resep belum terkonfirmasi).</span>}</p>
            <h3 className="mb-1 font-semibold">HPP dan laba kotor bahan per produk</h3>
            <Table rows={(data.rows ?? []) as Row[]} foot={data.totals as Row} cols={[['name', 'Produk'], ['category', 'Kategori'], ['quantity', 'Terjual'], ['net', 'Penjualan bersih', rp], ['cost', 'HPP bahan', rp], ['margin', 'Laba kotor', rp], ['marginPct', 'Margin', (v) => (v === null || v === undefined ? '—' : `${String(v).replace('.', ',')}%`)], ['complete', 'HPP', (v) => (v ? 'Lengkap' : '⚠ Belum lengkap')]]} />
            <h3 className="mb-1 mt-4 font-semibold">Kerugian stok pada periode (terbuang, koreksi, opname)</h3>
            <Table rows={(data.losses ?? []) as Row[]} cols={[['name', 'Bahan'], ['kind', 'Jenis'], ['quantity', 'Jumlah'], ['unit', 'Satuan'], ['value', 'Nilai', rp], ['unknownQuantity', 'Tanpa harga']]} />
            <h3 className="mb-1 mt-4 font-semibold">Nilai stok saat ini</h3>
            <Table rows={(((data.stock as unknown as Row)?.rows) ?? []) as unknown as Row[]} foot={{ value: (((data.stock as unknown as Row)?.totals) as unknown as Row)?.value }} cols={[['name', 'Bahan'], ['quantity', 'Stok'], ['baseUnit', 'Satuan'], ['avgCost', 'Rata-rata/satuan', (v) => (v === null || v === undefined ? '—' : rp(v))], ['value', 'Nilai', rp], ['costMissing', 'Harga', (v) => (v ? '⚠ Sebagian belum diisi' : 'Lengkap')]]} />
            <p className="mt-2 text-xs text-slate-500">{data.note as string}</p>
          </>}
          {tab === 'cashflow' && <CashFlow d={data} />}
          {tab === 'bank' && <BankReport d={data} />}
          {tab === 'qrismatch' && <>
            {data.totals != null && <div className="mb-3 grid grid-cols-3 gap-2">
              <Stat label="Cocok dengan mutasi bank" value={rp((data.totals as Row).matchedAmount)} sub={`${(data.totals as Row).matched} transaksi`} />
              <Stat label="Belum masuk rekening" value={rp((data.totals as Row).unmatchedPosAmount)} sub={`${(data.totals as Row).unmatchedPos} transaksi, perlu dicek`} />
              <Stat label="Masuk rekening tanpa pembayaran" value={rp((data.totals as Row).bankOnlyAmount)} sub={`${(data.totals as Row).bankOnly} mutasi`} />
            </div>}
            <Table rows={rows} cols={[['status', 'Status'], ['date', 'Tgl bayar'], ['label', 'Transaksi'], ['amount', 'Nilai', rp], ['reference', 'Referensi'], ['bankDate', 'Tgl bank'], ['bankDescription', 'Mutasi bank'], ['by', 'Cara cocok']]} />
            <p className="mt-2 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'consignment' && <>
            <Table rows={rows} foot={data.totals} cols={[['vendor', 'Penitip'], ['opening', 'Saldo awal', rp], ['received', 'QRIS diterima', rp], ['paid', 'Tunai dibayar', rp], ['closing', 'Saldo akhir (utang)', rp]]} />
            <h3 className="mb-1 mt-4 font-semibold">Rincian catatan</h3>
            <Table rows={(data.entries ?? []) as Row[]} cols={[['date', 'Tanggal'], ['vendor', 'Penitip'], ['kind', 'Jenis', (v) => (v === 'QRIS_RECEIVED' ? 'QRIS diterima' : 'Tunai dibayar')], ['amount', 'Nilai', rp], ['reference', 'Bukti QRIS'], ['note', 'Catatan'], ['recordedBy', 'Pencatat']]} />
            <p className="mt-2 text-xs text-slate-500">{data.note}</p>
          </>}
          {tab === 'shifts' && <>
            <Table rows={rows} foot={data.totals} cols={[['cashierName', 'Kasir'], ['closedAt', 'Ditutup', dt], ['opening', 'Awal', rp], ['cashSales', 'Penjualan tunai', rp], ['cashIn', 'Cash-in', rp], ['cashRefunds', 'Refund', rp], ['cashExpenses', 'Pengeluaran', rp], ['cashPayroll', 'Upah dari laci', rp], ['cashConsignment', 'Bayar titipan', rp], ['cashOut', 'Setor/tarik owner', rp], ['expected', 'Seharusnya', rp], ['counted', 'Dihitung', rp], ['difference', 'Selisih', rp], ['differenceReason', 'Alasan']]} />
            {Number(data.openShifts) > 0 && <p className="mt-2 text-sm text-amber-800">{String(data.openShifts)} shift masih terbuka (belum masuk laporan ini).</p>}
          </>}
        </div>
      )}
    </div>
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

function CashFlow({ d }: { d: Rep }) {
  const t = (d.totals ?? {}) as Row; const sum = (d.summary ?? []) as Row[]; const mv = (d.movements ?? []) as Row[];
  const KIND: Record<string, string> = { ATM_WITHDRAWAL: 'Tarik tunai ATM', OWNER_CAPITAL: 'Modal dari owner', OTHER_IN: 'Lainnya' };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Omzet tunai" value={rp(t.cashSales)} sub={`${t.shifts} shift ditutup`} />
        <Stat label="Cash-in laci" value={rp(t.cashIn)} />
        <Stat label="Kas seharusnya" value={rp(t.expected)} sub={`Dihitung fisik ${rp(t.counted)}`} />
        <Stat label="Selisih fisik" value={rp(t.difference)} sub={Number(t.difference) === 0 ? 'Cocok' : 'Periksa alasan di laporan Shift'} />
      </div>
      <section><h3 className="font-semibold">Uang masuk dan keluar laci</h3><Table rows={sum} cols={[['group', 'Arah'], ['label', 'Keterangan'], ['amount', 'Nilai', rp]]} /></section>
      <section><h3 className="font-semibold">Rincian cash-in (dari mana saja)</h3><Table rows={mv} cols={[['date', 'Tanggal'], ['kind', 'Jenis', (v) => KIND[String(v)] ?? String(v)], ['description', 'Keterangan'], ['bankAccount', 'Rekening', (v) => String(v ?? '—')], ['amount', 'Nilai', rp], ['recordedBy', 'Pencatat']]} /></section>
      <p className="text-xs text-slate-500">{String(d.note ?? '')}</p>
    </div>
  );
}

function BankReport({ d }: { d: Rep }) {
  const rows = (d.rows ?? []) as Row[]; const qc = (d.qrisCheck ?? []) as Row[]; const ac = (d.atmCheck ?? []) as Row[]; const dc = (d.depositCheck ?? []) as Row[];
  return (
    <div className="space-y-4">
      <Table rows={rows} foot={d.totals} cols={[['account', 'Rekening'], ['opening', 'Saldo awal', rp], ['qris', 'QRIS masuk', rp], ['otherIn', 'Masuk lain', rp], ['atm', 'Tarik ATM', rp], ['fee', 'Biaya bank', rp], ['otherOut', 'Keluar lain', rp], ['closing', 'Saldo akhir (buku)', rp], ['lastStatementDate', 'Cek bank'], ['lastDifference', 'Selisih cek', (v) => (v == null ? '—' : rp(v))]]} />
      <section><h3 className="font-semibold">Pembanding QRIS</h3><Table rows={qc} cols={[['label', 'Keterangan'], ['amount', 'Nilai', rp]]} /></section>
      <section><h3 className="font-semibold">Pembanding setor tunai ke rekening</h3><Table rows={dc} cols={[['label', 'Keterangan'], ['amount', 'Nilai', rp]]} /></section>
      <section><h3 className="font-semibold">Pembanding tarik tunai ATM</h3><Table rows={ac} cols={[['label', 'Keterangan'], ['amount', 'Nilai', rp]]} /></section>
      <p className="text-xs text-slate-500">{String(d.note ?? '')}</p>
    </div>
  );
}

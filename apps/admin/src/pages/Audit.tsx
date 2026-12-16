import { Fragment, useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

interface Row { id: number; createdAt: string; action: string; entityType: string; entityId: string; metadata: Record<string, unknown>; requestId: string | null; actorId: string | null; actorName: string | null; actorUsername: string | null; deviceName: string | null }
interface Page { rows: Row[]; nextBefore: number | null }

const GROUPS: [string, string][] = [
  ['order.', 'Order'], ['payment.', 'Pembayaran'], ['kitchen.', 'Dapur'], ['cash_session.', 'Shift kasir'], ['expense.', 'Pengeluaran'], ['inventory.', 'Stok'],
  ['recipe.', 'Resep & porsi'], ['purchasing.', 'Pembelian'], ['menu.', 'Menu & harga'], ['user.', 'Pengguna'], ['role.', 'Role & izin'], ['printer.', 'Printer'], ['print.', 'Cetak'],
  ['payroll.', 'Gaji'], ['employee.', 'Karyawan'], ['attendance.', 'Absensi'], ['extra_bonus.', 'Bonus ekstra'], ['weekend_bonus.', 'Bonus Sabtu/Minggu'], ['sync.', 'Sinkronisasi'],
];
const LABEL: Record<string, string> = {
  'order.created': 'Order dibuat', 'order.items_added': 'Item ditambahkan', 'order.sent_to_kitchen': 'Dikirim ke dapur', 'order.item_cancelled': 'Item dibatalkan', 'order.cancelled': 'Order dibatalkan',
  'order.checkout': 'Tagihan dibuka', 'order.reopened': 'Order dibuka kembali', 'order.discount_changed': 'Diskon diubah', 'order.table_moved': 'Pindah meja', 'order.split': 'Tagihan dipisah',
  'order.merged': 'Tagihan digabung', 'order.refunded': 'Refund', 'payment.cash_received': 'Pembayaran tunai', 'payment.qris_pending': 'QRIS menunggu verifikasi', 'payment.qris_verified': 'QRIS diverifikasi',
  'payment.qris_rejected': 'QRIS ditolak', 'cash_session.opened': 'Shift dibuka', 'cash_session.closed': 'Shift ditutup', 'menu.product.price_changed': 'Harga produk diubah',
  'user.created': 'Pengguna dibuat', 'user.updated': 'Pengguna diubah', 'user.roles_changed': 'Role pengguna diubah', 'user.password_reset': 'Password direset', 'role.permissions_changed': 'Izin role diubah',
  'recipe.confirmed': 'Resep dikonfirmasi', 'recipe.stock_shortfall': 'Stok kurang saat dipotong', 'recipe.portion_claimed': 'Porsi siap saji dipakai', 'recipe.portion_expired': 'Porsi kedaluwarsa',
  'recipe.hold_setting_changed': 'Lama tahan porsi diubah', 'inventory.waste': 'Waste stok', 'inventory.adjustment': 'Koreksi stok', 'inventory.opname': 'Stok opname',
  'expense.approved': 'Pengeluaran disetujui', 'expense.rejected': 'Pengeluaran ditolak', 'expense.voided': 'Pengeluaran dibatalkan', 'payroll.paid': 'Gaji dibayar', 'payroll.voided': 'Pembayaran gaji dibatalkan',
};
const jakarta = (s: string) => new Date(s).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'medium' });
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export function Audit() {
  const fail = useApp((s) => s.fail);
  const [f, setF] = useState({ from: shift(today(), -6), to: today(), action: '', actorId: '', q: '', entityId: '' });
  const [rows, setRows] = useState<Row[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [actions, setActions] = useState<string[]>([]);
  const [actors, setActors] = useState<{ id: string; fullName: string }[]>([]);

  const query = useCallback((before?: number) => {
    const p = new URLSearchParams({ limit: '50', from: `${f.from}T00:00:00+07:00`, to: `${f.to}T23:59:59.999+07:00` });
    if (f.action) p.set('action', f.action); if (f.actorId) p.set('actorId', f.actorId);
    if (f.q.trim()) p.set('q', f.q.trim()); if (f.entityId.trim()) p.set('entityId', f.entityId.trim());
    if (before) p.set('before', String(before));
    return `/audit-logs?${p}`;
  }, [f]);

  const load = useCallback(async () => {
    setLoading(true);
    try { const r = await api.get<Page>(query()); setRows(r.rows); setNext(r.nextBefore); setOpen(null); } catch (e) { fail(e); } finally { setLoading(false); }
  }, [query, fail]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void api.get<string[]>('/audit-logs/actions').then(setActions).catch(fail); void api.get<{ id: string; fullName: string }[]>('/audit-logs/actors').then(setActors).catch(fail); }, [fail]);

  const more = async () => {
    if (!next) return;
    setLoading(true);
    try { const r = await api.get<Page>(query(next)); setRows((x) => [...x, ...r.rows]); setNext(r.nextBefore); } catch (e) { fail(e); } finally { setLoading(false); }
  };

  return (
    <div className="space-y-3">
      <h2 className="text-xl font-bold">Audit log</h2>
      <p className="text-sm text-slate-600">Catatan aksi penting (order, pembayaran, stok, harga, pengguna, dll.). Hanya bisa dibaca: tidak ada yang dapat diubah atau dihapus. Waktu dalam WIB.</p>
      <div className="card flex flex-wrap items-end gap-2 p-3 text-sm">
        <label className="flex flex-col">Dari<input type="date" className="inp" value={f.from} max={f.to} onChange={(e) => e.target.value && setF({ ...f, from: e.target.value })} /></label>
        <label className="flex flex-col">Sampai<input type="date" className="inp" value={f.to} onChange={(e) => e.target.value && setF({ ...f, to: e.target.value })} /></label>
        <label className="flex flex-col">Jenis aksi
          <select className="inp" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>
            <option value="">Semua</option>
            {GROUPS.map(([k, v]) => <option key={k} value={k}>{v} (semua)</option>)}
            <optgroup label="Aksi tertentu">{actions.map((a) => <option key={a} value={a}>{LABEL[a] ?? a}</option>)}</optgroup>
          </select></label>
        <label className="flex flex-col">Pelaku
          <select className="inp" value={f.actorId} onChange={(e) => setF({ ...f, actorId: e.target.value })}><option value="">Semua</option>{actors.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</select></label>
        <label className="flex flex-col">Cari teks<input className="inp" placeholder="alasan, nama, dll." value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
        <label className="flex flex-col">ID entitas<input className="inp" placeholder="ID order/item/…" value={f.entityId} onChange={(e) => setF({ ...f, entityId: e.target.value })} /></label>
        {loading && <span className="text-slate-500">Memuat…</span>}
      </div>
      <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Waktu</th><th>Pelaku</th><th>Aksi</th><th>Entitas</th><th></th></tr></thead>
        <tbody>{rows.map((r) => (
          <Fragment key={r.id}>
            <tr className="border-b border-slate-100 align-top">
              <td className="whitespace-nowrap p-3">{jakarta(r.createdAt)}</td>
              <td>{r.actorName ?? '—'}{r.deviceName && <span className="block text-xs text-slate-500">{r.deviceName}</span>}</td>
              <td>{LABEL[r.action] ?? r.action}<span className="block text-xs text-slate-500">{r.action}</span></td>
              <td>{r.entityType}<span className="block max-w-48 truncate text-xs text-slate-500" title={r.entityId}>{r.entityId}</span></td>
              <td className="p-2 text-right"><button className="btn btn-ghost" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Tutup' : 'Detail'}</button></td>
            </tr>
            {open === r.id && <tr className="border-b border-slate-100 bg-slate-50"><td colSpan={5} className="p-3">
              <pre className="overflow-x-auto whitespace-pre-wrap text-xs">{JSON.stringify(r.metadata, null, 2)}</pre>
              <p className="mt-1 text-xs text-slate-500">ID log {r.id}{r.requestId && ` · request ${r.requestId}`}{r.actorUsername && ` · @${r.actorUsername}`}</p></td></tr>}
          </Fragment>
        ))}</tbody></table>
        {!loading && rows.length === 0 && <p className="p-4 text-slate-500">Tidak ada catatan pada filter ini.</p>}</div>
      {next && <button className="btn btn-ghost w-full" disabled={loading} onClick={() => void more()}>Muat lebih banyak</button>}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';

interface Vendor { id: string; name: string; isActive: boolean; received: number; paid: number; balance: number }
interface Entry { id: string; vendorName: string; kind: 'QRIS_RECEIVED' | 'CASH_PAID'; date: string; amount: number; reference: string | null; note: string | null; status: string }

/** Titipan: uang pelanggan (QRIS) milik penjual lain, mis. krupuk. Bukan penjualan restoran dan bukan biaya. */
export function ConsignmentModal({ onClose }: { onClose: () => void }) {
  const { can, fail, notify, tick } = useApp();
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [f, setF] = useState({ vendorId: '', kind: 'QRIS_RECEIVED', amount: '', reference: '', note: '' });
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const [v, e] = await Promise.all([api.get<Vendor[]>('/consignment/vendors'), api.get<Entry[]>('/consignment/entries')]);
      setVendors(v); setEntries(e.slice(0, 20));
    } catch (err) { fail(err); }
  }, [fail]);
  useEffect(() => { void load(); }, [load, tick]);
  const amount = Number(f.amount.replace(/\D/g, ''));
  const vendor = vendors.find((v) => v.id === f.vendorId);
  const valid = f.vendorId && amount > 0 && (f.kind === 'CASH_PAID' || f.reference.trim().length >= 3);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await fn(); notify(ok); await load(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); } };
  const submit = async () => {
    const ok = await run(() => api.post('/consignment/entries', { id: uuid(), vendorId: f.vendorId, kind: f.kind, amount, ...(f.reference.trim() ? { reference: f.reference.trim() } : {}), ...(f.note.trim() ? { note: f.note.trim() } : {}) }),
      f.kind === 'QRIS_RECEIVED' ? 'QRIS titipan dicatat' : 'Pembayaran ke penitip dicatat');
    if (ok) setF({ ...f, amount: '', reference: '', note: '' });
  };
  return (
    <Modal title="Titipan (krupuk, dll.)" onClose={onClose} wide>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
        Uang titipan <strong>bukan penjualan</strong> dan bukan biaya restoran. Catat QRIS yang masuk atas nama penitip <strong>setelah diverifikasi di aplikasi merchant</strong>, lalu catat saat tunai dibayarkan dari laci (butuh shift terbuka).
      </p>
      <div className="mb-3 grid gap-1 text-sm">
        {vendors.filter((v) => v.isActive).map((v) => <div key={v.id} className="flex justify-between rounded-lg bg-slate-100 px-3 py-2"><span>{v.name}</span><span>Utang ke penitip: <strong>{formatRupiah(v.balance)}</strong></span></div>)}
        {!vendors.length && <p className="text-slate-500">Belum ada penitip{can('consignment.manage') ? '. Tambahkan di bawah.' : '. Minta manager menambahkan.'}</p>}
      </div>
      <fieldset className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-semibold">Catat titipan</legend>
        <select aria-label="Penitip" className="rounded-lg border border-slate-300 p-2" value={f.vendorId} onChange={(e) => setF({ ...f, vendorId: e.target.value })}>
          <option value="">Pilih penitip…</option>{vendors.filter((v) => v.isActive).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        <select aria-label="Jenis titipan" className="rounded-lg border border-slate-300 p-2" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          <option value="QRIS_RECEIVED">QRIS masuk (pelanggan bayar krupuk)</option><option value="CASH_PAID">Bayar tunai ke penitip (dari laci)</option>
        </select>
        <input aria-label="Nilai titipan (Rp)" className="rounded-lg border border-slate-300 p-2" placeholder="Nilai (Rp)" inputMode="numeric" value={f.amount ? new Intl.NumberFormat('id-ID').format(amount) : ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        {f.kind === 'QRIS_RECEIVED'
          ? <input aria-label="Bukti QRIS" className="rounded-lg border border-slate-300 p-2" placeholder="No. referensi / jam masuk di merchant" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
          : <span className="self-center text-sm text-slate-500">{vendor ? `Maks. ${formatRupiah(vendor.balance)} (saldo)` : 'Tanggal: hari ini'}</span>}
        <input aria-label="Catatan titipan" className="col-span-2 rounded-lg border border-slate-300 p-2" placeholder="Catatan (opsional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <button className="btn btn-primary col-span-2" disabled={!valid || busy} onClick={submit}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
      </fieldset>
      {can('consignment.manage') && (
        <div className="mb-4 flex gap-2">
          <input aria-label="Nama penitip baru" className="flex-1 rounded-lg border border-slate-300 p-2" placeholder="Nama penitip baru" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button className="btn btn-ghost" disabled={newName.trim().length < 2 || busy} onClick={async () => { if (await run(() => api.post('/consignment/vendors', { name: newName.trim() }), 'Penitip ditambahkan')) setNewName(''); }}>Tambah penitip</button>
        </div>
      )}
      <h3 className="mb-1 font-semibold">Catatan terakhir</h3>
      <ul className="space-y-1 text-sm">
        {entries.map((e) => <li key={e.id} className={`flex justify-between rounded-lg border p-2 ${e.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
          <span>{e.date} · {e.vendorName} · {e.kind === 'QRIS_RECEIVED' ? 'QRIS masuk' : 'Tunai dibayar'}{e.reference ? ` (${e.reference})` : ''}</span><span>{formatRupiah(e.amount)}</span></li>)}
        {!entries.length && <li className="text-slate-500">Belum ada catatan.</li>}
      </ul>
    </Modal>
  );
}

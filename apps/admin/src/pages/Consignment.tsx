import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { rp, useAct, useLoad } from '../lib/ui';

interface Vendor { id: string; name: string; isActive: boolean; received: number; paid: number; balance: number }
interface Entry { id: string; vendorName: string; kind: string; date: string; amount: number; reference: string | null; note: string | null; status: string; voidReason: string | null; createdByName: string }

export function Consignment() {
  const manage = useApp((s) => s.can)('consignment.manage');
  const [vendors, reloadV] = useLoad<Vendor[]>('/consignment/vendors');
  const [entries, reloadE] = useLoad<Entry[]>('/consignment/entries');
  const act = useAct(async () => { await Promise.all([reloadV(), reloadE()]); });
  const [name, setName] = useState('');
  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold">Titipan (krupuk, dll.)</h2>
      <p className="text-sm text-slate-600">Uang QRIS yang diterima atas nama penjual lain. Bukan penjualan dan bukan biaya restoran. Saldo = QRIS diterima − tunai yang sudah dibayarkan ke penitip.</p>
      <section>
        <div className="card mb-3 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Penitip</th><th>QRIS diterima</th><th>Tunai dibayar</th><th>Saldo (utang)</th><th>Status</th><th /></tr></thead>
          <tbody>{(vendors ?? []).map((v) => <tr key={v.id} className="border-b"><td className="p-3">{v.name}</td><td>{rp(v.received)}</td><td>{rp(v.paid)}</td><td className="font-semibold">{rp(v.balance)}</td><td>{v.isActive ? 'Aktif' : 'Nonaktif'}</td>
            <td>{manage && <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => act(() => api.patch(`/consignment/vendors/${v.id}`, { isActive: !v.isActive }), v.isActive ? 'Penitip dinonaktifkan' : 'Penitip diaktifkan')}>{v.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>}</td></tr>)}</tbody></table></div>
        {manage && <div className="flex gap-2"><input aria-label="Nama penitip" className="flex-1 rounded-lg border border-slate-300 p-2" placeholder="Nama penitip baru" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary" disabled={name.trim().length < 2} onClick={async () => { if (await act(() => api.post('/consignment/vendors', { name: name.trim() }), 'Penitip ditambahkan')) setName(''); }}>Tambah</button></div>}
      </section>
      <section>
        <h3 className="mb-2 text-lg font-semibold">Catatan terakhir</h3>
        <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Tanggal</th><th>Penitip</th><th>Jenis</th><th>Nilai</th><th>Bukti / catatan</th><th>Pencatat</th><th /></tr></thead>
          <tbody>{(entries ?? []).map((e) => <tr key={e.id} className={`border-b ${e.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}><td className="p-3">{e.date}</td><td>{e.vendorName}</td><td>{e.kind === 'QRIS_RECEIVED' ? 'QRIS masuk' : 'Tunai dibayar'}</td><td>{rp(e.amount)}</td><td>{[e.reference, e.note].filter(Boolean).join(' · ')}</td><td>{e.createdByName}</td>
            <td>{manage && e.status === 'POSTED' && <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => { const reason = window.prompt('Alasan pembatalan (min. 3 huruf)'); if (reason && reason.trim().length >= 3) void act(() => api.post(`/consignment/entries/${e.id}/void`, { reason: reason.trim() }), 'Catatan dibatalkan'); }}>Batalkan</button>}</td></tr>)}</tbody></table></div>
      </section>
    </div>
  );
}

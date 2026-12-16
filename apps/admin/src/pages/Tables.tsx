import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { useAct, useLoad } from '../lib/ui';

interface Table { id: string; tableNumber: number; name: string | null; areaId: string; capacity: number; shape: string; status: string; activeOrderCount: number }
interface Layout { areas: { id: string; name: string }[]; tables: Table[] }
const STATUS: Record<string, string> = { EMPTY: 'Kosong', OCCUPIED: 'Terisi', WAITING_PAYMENT: 'Menunggu bayar', DISABLED: 'Nonaktif' };
const SHAPE: Record<string, string> = { ROUND: 'Bulat', SQUARE: 'Persegi', RECTANGLE: 'Persegi panjang' };

export function Tables() {
  const [lay, reload] = useLoad<Layout>('/tables/layout');
  const act = useAct(reload);
  const can = useApp((s) => s.can);
  const manage = can('table.manage');
  const [f, setF] = useState({ number: '', name: '', capacity: '4', shape: 'SQUARE' });
  const [edit, setEdit] = useState<{ id: string; name: string; capacity: string } | null>(null);
  const tables = lay?.tables ?? [];
  const next = tables.reduce((m, t) => Math.max(m, t.tableNumber), 0) + 1;

  return (
    <div>
      <h2 className="mb-3 text-xl font-bold">Meja</h2>
      <p className="mb-3 text-sm text-slate-600">Tambah, ubah nama/kapasitas, dan nonaktifkan meja. Meja yang masih punya order aktif tidak bisa dinonaktifkan. Posisi di denah diatur lewat mode edit di aplikasi POS.</p>
      <div className="card mb-4 overflow-x-auto"><table className="w-full text-left"><thead className="border-b text-sm text-slate-600"><tr><th className="p-3">No.</th><th>Nama</th><th>Kapasitas</th><th>Bentuk</th><th>Status</th><th></th></tr></thead>
        <tbody>{tables.map((t) => (
          <tr key={t.id} className="border-b border-slate-100">
            <td className="p-3 font-semibold">{t.tableNumber}</td>
            <td>{edit?.id === t.id ? <input aria-label="Nama meja" className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /> : (t.name ?? '—')}</td>
            <td>{edit?.id === t.id ? <input aria-label="Kapasitas" className="inp w-20" inputMode="numeric" value={edit.capacity} onChange={(e) => setEdit({ ...edit, capacity: e.target.value })} /> : t.capacity}</td>
            <td>{SHAPE[t.shape] ?? t.shape}</td>
            <td>{STATUS[t.status] ?? t.status}</td>
            <td className="space-x-2 p-2 text-right">{manage && (edit?.id === t.id ? <>
              <button className="btn btn-primary" onClick={async () => { if (await act(() => api.patch(`/tables/${t.id}`, { name: edit.name.trim() || undefined, capacity: Number(edit.capacity) }), 'Meja diperbarui')) setEdit(null); }}>Simpan</button>
              <button className="btn btn-ghost" onClick={() => setEdit(null)}>Batal</button></> : <>
              <button className="btn btn-ghost" onClick={() => setEdit({ id: t.id, name: t.name ?? '', capacity: String(t.capacity) })}>Ubah</button>
              {t.status === 'DISABLED'
                ? <button className="btn btn-ghost" onClick={() => void act(() => api.post(`/tables/${t.id}/enable`), 'Meja diaktifkan')}>Aktifkan</button>
                : <button className="btn btn-danger" onClick={() => { if (confirm(`Nonaktifkan meja ${t.tableNumber}?`)) void act(() => api.post(`/tables/${t.id}/disable`), 'Meja dinonaktifkan'); }}>Nonaktifkan</button>}</>)}</td>
          </tr>))}</tbody></table>
        {lay && tables.length === 0 && <p className="p-4 text-slate-500">Belum ada meja.</p>}</div>
      {manage && lay?.areas[0] && (
        <fieldset className="card grid grid-cols-2 gap-2 p-3 md:grid-cols-5"><legend className="px-1 text-sm font-semibold">Tambah meja</legend>
          <input className="inp" aria-label="Nomor meja" placeholder={`Nomor (mis. ${next})`} inputMode="numeric" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
          <input className="inp" aria-label="Nama meja" placeholder="Nama (opsional)" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="inp" aria-label="Kapasitas baru" placeholder="Kapasitas" inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} />
          <select className="inp" aria-label="Bentuk" value={f.shape} onChange={(e) => setF({ ...f, shape: e.target.value })}>{Object.entries(SHAPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <button className="btn btn-primary" disabled={!Number(f.number)} onClick={async () => {
            if (await act(() => api.post('/tables', { tableNumber: Number(f.number), areaId: lay.areas[0].id, capacity: Number(f.capacity) || 4, shape: f.shape, ...(f.name.trim() ? { name: f.name.trim() } : {}) }), 'Meja ditambahkan')) setF({ ...f, number: '', name: '' });
          }}>Tambah meja</button>
        </fieldset>
      )}
    </div>
  );
}

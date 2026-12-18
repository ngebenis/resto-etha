import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { useAct, useLoad } from '../lib/ui';

interface Table { id: string; tableNumber: number; tableLabel: string; name: string | null; areaId: string; capacity: number; shape: string; status: string; activeOrderCount: number }
interface Area { id: string; name: string; sortOrder: number; isActive: boolean; tableCount: number; activeTableCount: number }
interface Layout { areas: { id: string; name: string }[]; tables: Table[] }
const STATUS: Record<string, string> = { EMPTY: 'Kosong', OCCUPIED: 'Terisi', WAITING_PAYMENT: 'Menunggu bayar', DISABLED: 'Nonaktif' };
const SHAPE: Record<string, string> = { ROUND: 'Bulat', SQUARE: 'Persegi', RECTANGLE: 'Persegi panjang' };

export function Tables() {
  const [lay, reload] = useLoad<Layout>('/tables/layout');
  const [areas, reloadAreas] = useLoad<Area[]>('/tables/areas');
  const act = useAct(async () => { await Promise.all([reload(), reloadAreas()]); });
  const can = useApp((s) => s.can);
  const manage = can('table.manage');
  const [f, setF] = useState({ number: '', label: '', name: '', capacity: '4', shape: 'SQUARE' });
  const [edit, setEdit] = useState<{ id: string; label: string; name: string; capacity: string; areaId: string } | null>(null);
  const [areaName, setAreaName] = useState('');
  const [areaEdit, setAreaEdit] = useState<{ id: string; name: string } | null>(null);
  const areaList = areas ?? [];
  const areaOf = (id: string) => areaList.find((a) => a.id === id)?.name ?? '—';
  const usable = areaList.filter((a) => a.isActive);
  const tables = lay?.tables ?? [];
  const next = tables.reduce((m, t) => Math.max(m, t.tableNumber), 0) + 1;

  return (
    <div>
      <h2 className="mb-3 text-xl font-bold">Meja</h2>
      <p className="mb-3 text-sm text-slate-600">Tambah, ubah label/nama/kapasitas, dan nonaktifkan meja. Label (mis. 2A dan 2B untuk dua slot satu meja panjang, 1T) yang tampil di POS, dapur, dan struk. Meja yang masih punya order aktif tidak bisa dinonaktifkan. Posisi di denah diatur lewat mode edit di aplikasi POS.</p>
      <div className="card mb-4 overflow-x-auto"><table className="w-full text-left"><thead className="border-b text-sm text-slate-600"><tr><th className="p-3">Meja</th><th>Nama</th><th>Area</th><th>Kapasitas</th><th>Bentuk</th><th>Status</th><th></th></tr></thead>
        <tbody>{tables.map((t) => (
          <tr key={t.id} className="border-b border-slate-100">
            <td className="p-3 font-semibold">{edit?.id === t.id ? <input aria-label="Label meja" className="inp w-24" value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} /> : t.tableLabel}</td>
            <td>{edit?.id === t.id ? <input aria-label="Nama meja" className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /> : (t.name ?? '—')}</td>
            <td>{edit?.id === t.id ? <select aria-label="Area meja" className="inp" value={edit.areaId} onChange={(e) => setEdit({ ...edit, areaId: e.target.value })}>{usable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}{!usable.some((a) => a.id === edit.areaId) && <option value={edit.areaId}>{areaOf(edit.areaId)} (nonaktif)</option>}</select> : areaOf(t.areaId)}</td>
            <td>{edit?.id === t.id ? <input aria-label="Kapasitas" className="inp w-20" inputMode="numeric" value={edit.capacity} onChange={(e) => setEdit({ ...edit, capacity: e.target.value })} /> : t.capacity}</td>
            <td>{SHAPE[t.shape] ?? t.shape}</td>
            <td>{STATUS[t.status] ?? t.status}</td>
            <td className="space-x-2 p-2 text-right">{manage && (edit?.id === t.id ? <>
              <button className="btn btn-primary" onClick={async () => { if (await act(() => api.patch(`/tables/${t.id}`, { ...(edit.label.trim() && edit.label.trim() !== t.tableLabel ? { label: edit.label.trim() } : {}), name: edit.name.trim() || undefined, capacity: Number(edit.capacity), ...(edit.areaId !== t.areaId ? { areaId: edit.areaId } : {}) }), 'Meja diperbarui')) setEdit(null); }}>Simpan</button>
              <button className="btn btn-ghost" onClick={() => setEdit(null)}>Batal</button></> : <>
              <button className="btn btn-ghost" onClick={() => setEdit({ id: t.id, label: t.tableLabel, name: t.name ?? '', capacity: String(t.capacity), areaId: t.areaId })}>Ubah</button>
              {t.status === 'DISABLED'
                ? <button className="btn btn-ghost" onClick={() => void act(() => api.post(`/tables/${t.id}/enable`), 'Meja diaktifkan')}>Aktifkan</button>
                : <button className="btn btn-danger" onClick={() => { if (confirm(`Nonaktifkan meja ${t.tableLabel}?`)) void act(() => api.post(`/tables/${t.id}/disable`), 'Meja dinonaktifkan'); }}>Nonaktifkan</button>}</>)}</td>
          </tr>))}</tbody></table>
        {lay && tables.length === 0 && <p className="p-4 text-slate-500">Belum ada meja.</p>}</div>
      {manage && (usable[0] ?? lay?.areas[0]) && (
        <fieldset className="card grid grid-cols-2 gap-2 p-3 md:grid-cols-6"><legend className="px-1 text-sm font-semibold">Tambah meja</legend>
          <input className="inp" aria-label="Nomor meja" placeholder={`Nomor (mis. ${next})`} inputMode="numeric" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
          <input className="inp" aria-label="Label meja baru" placeholder="Label (mis. 2A; kosong = nomor)" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
          <input className="inp" aria-label="Nama meja" placeholder="Nama (opsional)" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="inp" aria-label="Kapasitas baru" placeholder="Kapasitas" inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} />
          <select className="inp" aria-label="Bentuk" value={f.shape} onChange={(e) => setF({ ...f, shape: e.target.value })}>{Object.entries(SHAPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <button className="btn btn-primary" disabled={!Number(f.number)} onClick={async () => {
            if (await act(() => api.post('/tables', { tableNumber: Number(f.number), ...(f.label.trim() ? { label: f.label.trim() } : {}), areaId: (usable[0]?.id ?? lay?.areas[0]?.id) as string, capacity: Number(f.capacity) || 4, shape: f.shape, ...(f.name.trim() ? { name: f.name.trim() } : {}) }), 'Meja ditambahkan')) setF({ ...f, number: '', label: '', name: '' });
          }}>Tambah meja</button>
        </fieldset>
      )}

      <h3 className="mb-2 mt-6 text-lg font-bold">Area</h3>
      <p className="mb-3 text-sm text-slate-600">Kelompok meja (mis. Area Utama, Teras). Area tidak dihapus agar riwayat tetap utuh; hanya dinonaktifkan, dan hanya jika semua mejanya sudah dinonaktifkan atau dipindah. Minimal satu area aktif.</p>
      <div className="card mb-4 overflow-x-auto"><table className="w-full text-left"><thead className="border-b text-sm text-slate-600"><tr><th className="p-3">Nama</th><th>Meja aktif</th><th>Total meja</th><th>Status</th><th></th></tr></thead>
        <tbody>{areaList.map((a) => (
          <tr key={a.id} className="border-b border-slate-100">
            <td className="p-3 font-semibold">{areaEdit?.id === a.id ? <input aria-label="Nama area" className="inp" value={areaEdit.name} onChange={(e) => setAreaEdit({ ...areaEdit, name: e.target.value })} /> : a.name}</td>
            <td>{a.activeTableCount}</td><td>{a.tableCount}</td><td>{a.isActive ? 'Aktif' : 'Nonaktif'}</td>
            <td className="space-x-2 p-2 text-right">{manage && (areaEdit?.id === a.id ? <>
              <button className="btn btn-primary" disabled={!areaEdit.name.trim()} onClick={async () => { if (await act(() => api.patch(`/tables/areas/${a.id}`, { name: areaEdit.name.trim() }), 'Area diperbarui')) setAreaEdit(null); }}>Simpan</button>
              <button className="btn btn-ghost" onClick={() => setAreaEdit(null)}>Batal</button></> : <>
              <button className="btn btn-ghost" onClick={() => setAreaEdit({ id: a.id, name: a.name })}>Ubah nama</button>
              {a.isActive
                ? <button className="btn btn-danger" onClick={() => { if (confirm(`Nonaktifkan area ${a.name}?`)) void act(() => api.post(`/tables/areas/${a.id}/deactivate`), 'Area dinonaktifkan'); }}>Nonaktifkan</button>
                : <button className="btn btn-ghost" onClick={() => void act(() => api.post(`/tables/areas/${a.id}/activate`), 'Area diaktifkan')}>Aktifkan</button>}</>)}</td>
          </tr>))}</tbody></table>
        {areas && areaList.length === 0 && <p className="p-4 text-slate-500">Belum ada area.</p>}</div>
      {manage && (
        <fieldset className="card flex flex-wrap gap-2 p-3"><legend className="px-1 text-sm font-semibold">Tambah area</legend>
          <input className="inp" aria-label="Nama area baru" placeholder="Nama area (mis. Teras)" value={areaName} onChange={(e) => setAreaName(e.target.value)} />
          <button className="btn btn-primary" disabled={!areaName.trim()} onClick={async () => { if (await act(() => api.post('/tables/areas', { name: areaName.trim() }), 'Area ditambahkan')) setAreaName(''); }}>Tambah area</button>
        </fieldset>
      )}
    </div>
  );
}

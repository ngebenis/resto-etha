import { useState } from 'react';
import { api } from '../lib/api';
import { useAct, useLoad } from '../lib/ui';

interface Station { id: string; name: string; isActive: boolean; isDefault: boolean; products: number }

export function Stations() {
  const [list, reload] = useLoad<Station[]>('/kitchen/stations/manage');
  const act = useAct(reload);
  const [name, setName] = useState('');
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Stasiun dapur</h2>
      <p className="text-sm text-slate-600">Stasiun menentukan layar KDS tujuan tiket. Produk dipasang ke stasiun di tab Menu. "Dapur Utama" adalah stasiun bawaan (tujuan produk tanpa stasiun) sehingga tidak bisa diganti nama atau dinonaktifkan. Stasiun yang masih punya produk aktif atau item belum selesai tidak bisa dinonaktifkan.</p>
      <div className="flex gap-2">
        <input aria-label="Nama stasiun baru" className="flex-1 rounded-lg border border-slate-300 p-2" placeholder="Nama stasiun baru (mis. Bakar)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary" disabled={name.trim().length < 2} onClick={async () => { if (await act(() => api.post('/kitchen/stations', { name: name.trim() }), 'Stasiun ditambahkan')) setName(''); }}>Tambah</button>
      </div>
      <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Stasiun</th><th>Produk aktif</th><th>Status</th><th /></tr></thead>
        <tbody>{(list ?? []).map((s) => (
          <tr key={s.id} className={`border-b ${s.isActive ? '' : 'text-slate-400'}`}>
            <td className="p-3">{edit?.id === s.id ? <input aria-label="Nama stasiun" className="w-full rounded border border-slate-300 p-1" value={edit.name} onChange={(e) => setEdit({ id: s.id, name: e.target.value })} /> : <>{s.name}{s.isDefault && <span className="ml-2 rounded bg-slate-200 px-1 text-xs">bawaan</span>}</>}</td>
            <td>{s.products}</td><td>{s.isActive ? 'Aktif' : 'Nonaktif'}</td>
            <td className="space-x-1 p-2 text-right">{!s.isDefault && (edit?.id === s.id
              ? <><button className="btn btn-primary !min-h-9 text-sm" disabled={edit.name.trim().length < 2} onClick={async () => { if (await act(() => api.patch(`/kitchen/stations/${s.id}`, { name: edit.name.trim() }), 'Nama diubah')) setEdit(null); }}>Simpan</button>
                <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => setEdit(null)}>Batal</button></>
              : <><button className="btn btn-ghost !min-h-9 text-sm" onClick={() => setEdit({ id: s.id, name: s.name })}>Ubah nama</button>
                <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => void act(() => api.patch(`/kitchen/stations/${s.id}`, { isActive: !s.isActive }), s.isActive ? 'Stasiun dinonaktifkan' : 'Stasiun diaktifkan')}>{s.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button></>)}</td>
          </tr>))}</tbody></table></div>
    </div>
  );
}

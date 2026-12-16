import { useState } from 'react';
import { api } from '../lib/api';
import { useAct, useLoad } from '../lib/ui';

type Group = 'FOOD' | 'PETTY_CASH';
interface Cat { id: string; name: string; isActive: boolean; isSample: boolean; group: Group }
const GROUP: Record<Group, string> = { FOOD: '1. Biaya bahan makanan', PETTY_CASH: '2. Biaya kas kecil' };

export function ExpenseCategories() {
  const [cats, reload] = useLoad<Cat[]>('/expenses/categories');
  const act = useAct(reload);
  const [name, setName] = useState('');
  const [group, setGroup] = useState<Group>('PETTY_CASH');
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  const list = cats ?? [];
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Kategori biaya</h2>
      <p className="text-sm text-slate-600">Kategori pengeluaran uang keluar dikelompokkan menjadi <strong>1. Biaya bahan makanan</strong> dan <strong>2. Biaya kas kecil</strong> di laporan. Kelompok 3 (biaya lain-lain: makan karyawan, free charge, bahan terbuang) tidak memakai kategori. Gaji karyawan dan bonus lewat modul Gaji. Kategori tidak dihapus: nonaktifkan agar tidak muncul di pilihan, riwayat tetap utuh. Mengubah kelompok juga mengubah posisi pengeluaran lama di laporan.</p>
      <div className="flex flex-wrap gap-2">
        <input aria-label="Nama kategori baru" className="flex-1 rounded-lg border border-slate-300 p-2" placeholder="Nama kategori baru" value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="Kelompok kategori baru" className="rounded-lg border border-slate-300 p-2" value={group} onChange={(e) => setGroup(e.target.value as Group)}>
          {(Object.keys(GROUP) as Group[]).map((g) => <option key={g} value={g}>{GROUP[g]}</option>)}
        </select>
        <button className="btn btn-primary" disabled={!name.trim()} onClick={async () => { if (await act(() => api.post('/expenses/categories', { name: name.trim(), group }), 'Kategori ditambahkan')) setName(''); }}>Tambah</button>
      </div>
      {(Object.keys(GROUP) as Group[]).map((g) => (
        <section key={g}>
          <h3 className="mb-1 font-semibold">{GROUP[g]}</h3>
          <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Kategori</th><th>Status</th><th>Kelompok</th><th /></tr></thead>
            <tbody>
              {list.filter((c) => c.group === g).map((c) => (
                <tr key={c.id} className={`border-b ${c.isActive ? '' : 'text-slate-400'}`}>
                  <td className="p-3">{edit?.id === c.id
                    ? <input aria-label="Nama kategori" className="w-full rounded border border-slate-300 p-1" value={edit.name} onChange={(e) => setEdit({ id: c.id, name: e.target.value })} />
                    : <>{c.name}{c.isSample && <span className="ml-2 rounded bg-amber-100 px-1 text-xs text-amber-900">contoh</span>}</>}</td>
                  <td>{c.isActive ? 'Aktif' : 'Nonaktif'}</td>
                  <td><select aria-label={`Kelompok ${c.name}`} className="rounded border border-slate-300 p-1" value={c.group} onChange={(e) => void act(() => api.patch(`/expenses/categories/${c.id}`, { group: e.target.value }), 'Kelompok diubah')}>
                    {(Object.keys(GROUP) as Group[]).map((x) => <option key={x} value={x}>{GROUP[x]}</option>)}</select></td>
                  <td className="space-x-1 p-2 text-right">
                    {edit?.id === c.id
                      ? <><button className="btn btn-primary !min-h-9 text-sm" disabled={edit.name.trim().length < 1} onClick={async () => { if (await act(() => api.patch(`/expenses/categories/${c.id}`, { name: edit.name.trim() }), 'Nama diubah')) setEdit(null); }}>Simpan</button>
                        <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => setEdit(null)}>Batal</button></>
                      : <><button className="btn btn-ghost !min-h-9 text-sm" onClick={() => setEdit({ id: c.id, name: c.name })}>Ubah nama</button>
                        <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => void act(() => api.patch(`/expenses/categories/${c.id}`, { isActive: !c.isActive }), c.isActive ? 'Kategori dinonaktifkan' : 'Kategori diaktifkan')}>{c.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button></>}
                  </td>
                </tr>))}
              {!list.some((c) => c.group === g) && <tr><td className="p-3 text-slate-500" colSpan={4}>Belum ada kategori.</td></tr>}
            </tbody></table></div>
        </section>))}
    </div>
  );
}

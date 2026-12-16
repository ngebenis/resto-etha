import { useAct, useLoad } from '../lib/ui';
import { api } from '../lib/api';

interface Device { id: string; name: string; kind: string; isActive: boolean; lastSeenAt: string | null; createdAt: string }
const fmt = (s: string | null) => (s ? new Date(s).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : '—');

export function Devices() {
  const [list, reload] = useLoad<Device[]>('/devices');
  const act = useAct(reload);
  return (
    <div>
      <h2 className="mb-3 text-xl font-bold">Perangkat</h2>
      <p className="mb-3 text-sm text-slate-600">Perangkat dicabut = tidak bisa login dan sesi yang berjalan ditolak pada permintaan berikutnya. Bisa dipulihkan kapan saja.</p>
      <div className="card overflow-x-auto"><table className="w-full text-left"><thead className="border-b text-sm text-slate-600"><tr><th className="p-3">Nama</th><th>Jenis</th><th>Terakhir aktif</th><th>Status</th><th></th></tr></thead>
        <tbody>{list?.map((d) => (
          <tr key={d.id} className="border-b border-slate-100"><td className="p-3">{d.name}</td><td>{d.kind}</td><td>{fmt(d.lastSeenAt)}</td>
            <td>{d.isActive ? <span className="text-emerald-800">Aktif</span> : <span className="text-red-700">Dicabut</span>}</td>
            <td className="p-2 text-right"><button className={`btn ${d.isActive ? 'btn-danger' : 'btn-ghost'}`} onClick={() => {
              if (d.isActive && !confirm(`Cabut perangkat “${d.name}”?`)) return;
              void act(() => api.post(`/devices/${d.id}/${d.isActive ? 'revoke' : 'restore'}`), d.isActive ? 'Perangkat dicabut' : 'Perangkat dipulihkan');
            }}>{d.isActive ? 'Cabut' : 'Pulihkan'}</button></td></tr>))}</tbody></table>
        {list?.length === 0 && <p className="p-4 text-slate-500">Belum ada perangkat.</p>}</div>
    </div>
  );
}

import { useState } from 'react';
import { api } from '../lib/api';
import { useAct, useLoad } from '../lib/ui';

interface Printer { id: string; name: string; role: 'RECEIPT' | 'KITCHEN'; transport: 'LAN' | 'BLUETOOTH'; stationId: string | null; host: string | null; port: number; paperWidthMm: 58 | 80; columns: number | null; effectiveColumns: number; printLogo: boolean; isActive: boolean; ownerDeviceName: string | null }
interface Job { id: string; kind: 'RECEIPT' | 'KITCHEN' | 'TEST'; status: 'PENDING' | 'PRINTING' | 'SENT' | 'FAILED'; lastError: string | null; isReprint: boolean; printerName: string; createdAt: string }
const JOB: Record<Job['status'], [string, string]> = {
  PENDING: ['Menunggu / mencoba lagi', 'bg-amber-100 text-amber-900'], PRINTING: ['Mengirim…', 'bg-sky-100 text-sky-900'],
  SENT: ['Terkirim ke printer', 'bg-emerald-100 text-emerald-900'], FAILED: ['Gagal', 'bg-red-100 text-red-800'],
};
const KIND: Record<Job['kind'], string> = { RECEIPT: 'Struk', KITCHEN: 'Tiket dapur', TEST: 'Tes' };

export function Printers() {
  const [printers, reloadP] = useLoad<Printer[]>('/printers');
  const [stations] = useLoad<{ id: string; name: string }[]>('/printers/stations');
  const [jobs, reloadJ] = useLoad<Job[]>('/print-jobs?limit=15');
  const reload = async () => { await Promise.all([reloadP(), reloadJ()]); };
  const act = useAct(reload);
  const [form, setForm] = useState({ name: '', role: 'RECEIPT', stationId: '', host: '', port: '9100', paper: '80' });
  const [edit, setEdit] = useState<{ id: string; name: string; host: string; port: string; paper: string; cols: string; bt: boolean; logo: boolean } | null>(null);
  return (
    <div>
      <h2 className="mb-3 text-xl font-bold">Printer</h2>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Printer LAN/Wi-Fi ESC/POS (port RAW, biasanya 9100), alamat IPv4 jaringan lokal. “Terkirim” berarti data sampai ke printer; printer tidak melaporkan apakah kertas keluar, jadi lakukan cetak tes pada printer asli.</p>
      <div className="mb-4 space-y-2">
        {printers?.length === 0 && <p className="text-slate-500">Belum ada printer.</p>}
        {printers?.map((p) => (
          <div key={p.id} className={`card flex flex-wrap items-center gap-2 p-3 ${p.isActive ? '' : 'opacity-60'}`}>
            {edit?.id === p.id ? (
              <div className="mr-auto flex flex-wrap gap-2">
                <input aria-label="Nama printer" className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                {!edit.bt && <input aria-label="Alamat IP" className="inp" value={edit.host} onChange={(e) => setEdit({ ...edit, host: e.target.value })} />}
                {!edit.bt && <input aria-label="Port" className="inp w-24" value={edit.port} onChange={(e) => setEdit({ ...edit, port: e.target.value })} />}
                <select aria-label="Lebar kertas" className="inp" value={edit.paper} onChange={(e) => setEdit({ ...edit, paper: e.target.value })}><option value="80">80 mm</option><option value="58">58 mm</option></select>
                <input aria-label="Jumlah kolom" className="inp w-40" type="number" min={20} max={64} placeholder="Kolom (kosong=otomatis)" value={edit.cols} onChange={(e) => setEdit({ ...edit, cols: e.target.value })} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.logo} onChange={(e) => setEdit({ ...edit, logo: e.target.checked })} /> Cetak logo</label>
              </div>
            ) : (
              <div className="mr-auto">
                <div className="font-semibold">{p.name} <span className="text-sm font-normal text-slate-500">· {p.role === 'RECEIPT' ? 'Struk' : `Dapur (${stations?.find((s) => s.id === p.stationId)?.name ?? '-'})`}</span></div>
                <div className="text-sm text-slate-600">{p.transport === 'BLUETOOTH' ? `Bluetooth · tablet ${p.ownerDeviceName ?? '-'}` : `${p.host}:${p.port}`} · {p.paperWidthMm} mm · {p.effectiveColumns} kolom{p.columns ? ' (manual)' : ''}{p.role === 'RECEIPT' && ` · logo ${p.printLogo ? 'ya' : 'tidak'}`} {!p.isActive && '· nonaktif'}</div>
              </div>
            )}
            {edit?.id === p.id ? <>
              <button className="btn btn-primary" onClick={async () => { if (await act(() => api.patch(`/printers/${p.id}`, { name: edit.name.trim(), ...(edit.bt ? {} : { host: edit.host.trim(), port: Number(edit.port) }), paperWidthMm: Number(edit.paper), columns: edit.cols.trim() === '' ? null : Number(edit.cols), printLogo: edit.logo }), 'Printer diperbarui')) setEdit(null); }}>Simpan</button>
              <button className="btn btn-ghost" onClick={() => setEdit(null)}>Batal</button></> : <>
              <button className="btn btn-ghost" disabled={!p.isActive} onClick={() => void act(() => api.post(`/printers/${p.id}/test`), 'Cetak tes dikirim')}>Cetak tes</button>
              <button className="btn btn-ghost" onClick={() => setEdit({ id: p.id, name: p.name, host: p.host ?? '', port: String(p.port), paper: String(p.paperWidthMm), cols: p.columns ? String(p.columns) : '', bt: p.transport === 'BLUETOOTH', logo: p.printLogo })}>Ubah</button>
              <button className="btn btn-ghost" onClick={() => void act(() => api.patch(`/printers/${p.id}`, { isActive: !p.isActive }), p.isActive ? 'Printer dinonaktifkan' : 'Printer diaktifkan')}>{p.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button></>}
          </div>
        ))}
      </div>
      <fieldset className="card mb-4 grid grid-cols-2 gap-2 p-3 md:grid-cols-3"><legend className="px-1 text-sm font-semibold">Tambah printer</legend>
        <input className="inp" placeholder="Nama (mis. Kasir)" aria-label="Nama baru" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select aria-label="Fungsi" className="inp" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="RECEIPT">Struk pelanggan</option><option value="KITCHEN">Tiket dapur</option></select>
        {form.role === 'KITCHEN' ? <select aria-label="Stasiun" className="inp" value={form.stationId} onChange={(e) => setForm({ ...form, stationId: e.target.value })}><option value="">Pilih stasiun…</option>{stations?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select> : <span />}
        <input className="inp" placeholder="IP (192.168.x.x)" aria-label="IP baru" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
        <input className="inp" aria-label="Port baru" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} />
        <select aria-label="Kertas" className="inp" value={form.paper} onChange={(e) => setForm({ ...form, paper: e.target.value })}><option value="80">Kertas 80 mm</option><option value="58">Kertas 58 mm</option></select>
        <button className="btn btn-primary col-span-full" disabled={!form.name.trim() || !form.host.trim() || (form.role === 'KITCHEN' && !form.stationId)} onClick={async () => {
          if (await act(() => api.post('/printers', { name: form.name.trim(), role: form.role, host: form.host.trim(), port: Number(form.port), paperWidthMm: Number(form.paper), ...(form.role === 'KITCHEN' ? { stationId: form.stationId } : {}) }), 'Printer ditambahkan')) setForm({ ...form, name: '', host: '' });
        }}>Tambah printer</button>
      </fieldset>
      <h3 className="mb-1 font-semibold">Pekerjaan cetak terakhir</h3>
      <ul className="space-y-1 text-sm">
        {jobs?.length === 0 && <li className="text-slate-500">Belum ada.</li>}
        {jobs?.map((j) => (
          <li key={j.id} className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 ${JOB[j.status][1]}`}>{JOB[j.status][0]}</span>
            <span>{KIND[j.kind]}{j.isReprint && j.kind === 'RECEIPT' ? ' (salinan)' : ''} · {j.printerName} · {new Date(j.createdAt).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })}</span>
            {j.lastError && j.status !== 'SENT' && <span className="text-red-700">{j.lastError}</span>}
            {j.status === 'FAILED' && <button className="btn btn-ghost" onClick={() => void act(() => api.post(`/print-jobs/${j.id}/retry`), 'Dicoba ulang')}>Coba lagi</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';

export interface Printer { id: string; name: string; role: 'RECEIPT' | 'KITCHEN'; stationId: string | null; host: string; port: number; paperWidthMm: 58 | 80; isActive: boolean }
export interface PrintJob { id: string; kind: 'RECEIPT' | 'KITCHEN' | 'TEST'; status: 'PENDING' | 'PRINTING' | 'SENT' | 'FAILED'; attempts: number; lastError: string | null; isReprint: boolean; orderId: string | null; printerName: string; createdAt: string }

export const JOB_STATUS: Record<PrintJob['status'], [string, string]> = {
  PENDING: ['Menunggu / mencoba lagi', 'bg-amber-100 text-amber-900'],
  PRINTING: ['Mengirim…', 'bg-sky-100 text-sky-900'],
  SENT: ['Terkirim ke printer', 'bg-emerald-100 text-emerald-900'],
  FAILED: ['Gagal', 'bg-red-100 text-red-800'],
};
const KIND: Record<PrintJob['kind'], string> = { RECEIPT: 'Struk', KITCHEN: 'Tiket dapur', TEST: 'Tes' };

export function PrintersModal({ onClose }: { onClose: () => void }) {
  const { fail, notify, tick } = useApp();
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [stations, setStations] = useState<{ id: string; name: string }[]>([]);
  const [jobs, setJobs] = useState<PrintJob[]>([]);
  const [form, setForm] = useState({ name: '', role: 'RECEIPT' as Printer['role'], stationId: '', host: '', port: '9100', paper: '80' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, s, j] = await Promise.all([api.get<Printer[]>('/printers'), api.get<{ id: string; name: string }[]>('/printers/stations'), api.get<PrintJob[]>('/print-jobs?limit=15')]);
      setPrinters(p); setStations(s); setJobs(j);
    } catch (e) { fail(e); }
  }, [fail]);
  useEffect(() => { void load(); }, [load, tick]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok); await load(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); }
  };
  const add = () => run(() => api.post('/printers', {
    name: form.name.trim(), role: form.role, host: form.host.trim(), port: Number(form.port), paperWidthMm: Number(form.paper),
    ...(form.role === 'KITCHEN' ? { stationId: form.stationId } : {}),
  }), 'Printer ditambahkan').then((ok) => { if (ok) setForm((f) => ({ ...f, name: '', host: '' })); });

  return (
    <Modal title="Printer" onClose={onClose} wide>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
        Printer LAN/Wi-Fi ESC/POS (port RAW, biasanya 9100). Alamat harus IP jaringan lokal. Status &ldquo;Terkirim&rdquo; berarti data sampai ke printer; printer tidak melaporkan apakah kertas benar-benar keluar — lakukan cetak tes pada printer asli.
      </p>
      <div className="mb-4 space-y-2">
        {printers.length === 0 && <p className="text-slate-500">Belum ada printer.</p>}
        {printers.map((p) => (
          <div key={p.id} className={`flex flex-wrap items-center gap-2 rounded-xl border p-3 ${p.isActive ? 'border-slate-200' : 'border-slate-200 opacity-60'}`}>
            <div className="mr-auto">
              <div className="font-semibold">{p.name} <span className="text-sm font-normal text-slate-500">· {p.role === 'RECEIPT' ? 'Struk' : `Dapur (${stations.find((s) => s.id === p.stationId)?.name ?? '-'})`}</span></div>
              <div className="text-sm text-slate-600">{p.host}:{p.port} · {p.paperWidthMm} mm {!p.isActive && '· nonaktif'}</div>
            </div>
            <button className="btn btn-ghost !min-h-10" disabled={busy || !p.isActive} onClick={() => run(() => api.post(`/printers/${p.id}/test`), 'Cetak tes dikirim')}>Cetak tes</button>
            <button className="btn btn-ghost !min-h-10" disabled={busy} onClick={() => run(() => api.patch(`/printers/${p.id}`, { isActive: !p.isActive }), p.isActive ? 'Printer dinonaktifkan' : 'Printer diaktifkan')}>{p.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>
          </div>
        ))}
      </div>

      <fieldset className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">Tambah printer</legend>
        <input className="rounded-lg border border-slate-300 p-2" placeholder="Nama (mis. Kasir)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select aria-label="Fungsi" className="rounded-lg border border-slate-300 p-2" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Printer['role'] })}>
          <option value="RECEIPT">Struk pelanggan</option><option value="KITCHEN">Tiket dapur</option>
        </select>
        {form.role === 'KITCHEN' ? (
          <select aria-label="Stasiun" className="rounded-lg border border-slate-300 p-2" value={form.stationId} onChange={(e) => setForm({ ...form, stationId: e.target.value })}>
            <option value="">Pilih stasiun…</option>{stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        ) : <span />}
        <input className="rounded-lg border border-slate-300 p-2" placeholder="IP (192.168.x.x)" inputMode="decimal" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
        <input aria-label="Port" className="rounded-lg border border-slate-300 p-2" value={form.port} inputMode="numeric" onChange={(e) => setForm({ ...form, port: e.target.value })} />
        <select aria-label="Lebar kertas" className="rounded-lg border border-slate-300 p-2" value={form.paper} onChange={(e) => setForm({ ...form, paper: e.target.value })}>
          <option value="80">Kertas 80 mm</option><option value="58">Kertas 58 mm</option>
        </select>
        <button className="btn btn-primary col-span-full" disabled={busy || !form.name.trim() || !form.host.trim() || (form.role === 'KITCHEN' && !form.stationId)} onClick={add}>Tambah printer</button>
      </fieldset>

      <h3 className="mb-1 font-semibold">Pekerjaan cetak terakhir</h3>
      <ul className="space-y-1 text-sm">
        {jobs.length === 0 && <li className="text-slate-500">Belum ada.</li>}
        {jobs.map((j) => (
          <li key={j.id} className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 ${JOB_STATUS[j.status][1]}`}>{JOB_STATUS[j.status][0]}</span>
            <span>{KIND[j.kind]}{j.isReprint && j.kind === 'RECEIPT' ? ' (salinan)' : ''} · {j.printerName} · {new Date(j.createdAt).toLocaleTimeString('id-ID')}</span>
            {j.lastError && j.status !== 'SENT' && <span className="text-red-700">{j.lastError}</span>}
            {j.status === 'FAILED' && <button className="btn btn-ghost !min-h-8 !px-3 text-sm" onClick={() => run(() => api.post(`/print-jobs/${j.id}/retry`), 'Dicoba ulang')}>Coba lagi</button>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

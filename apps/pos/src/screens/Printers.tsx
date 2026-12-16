import { useCallback, useEffect, useState } from 'react';
import { renderTestPage } from '@resto/shared';
import { api } from '../lib/api';
import { bt, btSupported, getLocalBt, setLocalBt, type LocalBtPrinter } from '../lib/btprinter';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';

export interface Printer { id: string; name: string; role: 'RECEIPT' | 'KITCHEN'; transport: 'LAN' | 'BLUETOOTH'; stationId: string | null; host: string | null; port: number; paperWidthMm: 58 | 80; columns: number | null; effectiveColumns: number; isActive: boolean; ownerDeviceId: string | null; ownerDeviceName: string | null }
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
  const [colEdit, setColEdit] = useState<{ id: string; value: string } | null>(null);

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
              <div className="text-sm text-slate-600">{p.transport === 'BLUETOOTH' ? `Bluetooth · tablet ${p.ownerDeviceName ?? '-'}` : `${p.host}:${p.port}`} · {p.paperWidthMm} mm · {p.effectiveColumns} kolom{p.columns ? ' (manual)' : ''} {!p.isActive && '· nonaktif'}</div>
              {colEdit?.id === p.id && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <label className="flex items-center gap-1">Kolom per baris <input aria-label="Jumlah kolom" type="number" min={20} max={64} inputMode="numeric" className="w-20 rounded-lg border border-slate-300 p-2" value={colEdit.value} onChange={(e) => setColEdit({ id: p.id, value: e.target.value })} /></label>
                  <button className="btn btn-primary !min-h-10" disabled={busy || !(Number(colEdit.value) >= 20 && Number(colEdit.value) <= 64)} onClick={async () => { if (await run(() => api.patch(`/printers/${p.id}`, { columns: Number(colEdit.value) }), 'Jumlah kolom disimpan')) setColEdit(null); }}>Simpan</button>
                  <button className="btn btn-ghost !min-h-10" disabled={busy || !p.columns} onClick={async () => { if (await run(() => api.patch(`/printers/${p.id}`, { columns: null }), 'Kolom kembali otomatis')) setColEdit(null); }}>Otomatis</button>
                  <button className="btn btn-ghost !min-h-10" onClick={() => setColEdit(null)}>Batal</button>
                  <span className="basis-full text-slate-500">Kalibrasi: cetak tes. Bila penggaris angka terpecah jadi dua baris, kecilkan kolom; bila berhenti jauh dari tepi kertas, besarkan. 20–64.</span>
                </div>
              )}
            </div>
            <button className="btn btn-ghost !min-h-10" disabled={busy || !p.isActive} onClick={() => run(() => api.post(`/printers/${p.id}/test`), 'Cetak tes dikirim')}>Cetak tes</button>
            <button className="btn btn-ghost !min-h-10" disabled={busy} onClick={() => setColEdit({ id: p.id, value: String(p.effectiveColumns) })}>Kolom</button>
            <button className="btn btn-ghost !min-h-10" disabled={busy} onClick={() => run(() => api.patch(`/printers/${p.id}`, { isActive: !p.isActive }), p.isActive ? 'Printer dinonaktifkan' : 'Printer diaktifkan')}>{p.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>
          </div>
        ))}
      </div>

      <BluetoothSection printers={printers} busy={busy} run={run} reload={load} />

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

/** Printer Bluetooth untuk struk kasir: dipasang pada tablet ini (hanya di aplikasi Android). */
function BluetoothSection({ printers, busy, run, reload }: { printers: Printer[]; busy: boolean; run: (fn: () => Promise<unknown>, ok: string) => Promise<boolean>; reload: () => Promise<void> }) {
  const { fail, notify } = useApp();
  const [local, setLocal] = useState<LocalBtPrinter | null>(getLocalBt());
  const [paired, setPaired] = useState<{ name: string; address: string }[] | null>(null);
  const [pick, setPick] = useState('');
  const [name, setName] = useState('Printer Kasir (Bluetooth)');
  const [paper, setPaper] = useState('80');
  const [work, setWork] = useState(false);

  if (!btSupported) return <p className="mb-4 rounded-lg bg-slate-50 p-2 text-sm text-slate-600">Printer Bluetooth hanya bisa dipasang dari aplikasi Android di tablet kasir.</p>;

  const search = async () => {
    setWork(true);
    try { const d = await bt.listPaired(); setPaired(d); setPick(d[0]?.address ?? ''); } catch (e) { fail(e); } finally { setWork(false); }
  };
  const register = async () => {
    const dev = paired?.find((d) => d.address === pick);
    if (!dev) return;
    setWork(true);
    try {
      const created = await api.post<Printer>('/printers', { name: name.trim(), role: 'RECEIPT', transport: 'BLUETOOTH', paperWidthMm: Number(paper) });
      const cfg = { address: dev.address, name: dev.name, serverPrinterId: created.id };
      setLocalBt(cfg); setLocal(cfg); setPaired(null); notify('Printer Bluetooth didaftarkan pada tablet ini');
      window.dispatchEvent(new Event('resto-bt-changed'));
      await reload();
    } catch (e) { fail(e); } finally { setWork(false); }
  };
  const directTest = async () => {
    if (!local) return;
    setWork(true);
    try {
      const mine = printers.find((p) => p.id === local.serverPrinterId);
      await bt.print(local.address, renderTestPage(local.name, mine?.paperWidthMm ?? 80, new Date().toLocaleString('id-ID'), mine?.columns).toBytes());
      notify('Tes langsung terkirim ke printer');
    } catch (e) { fail(e); } finally { setWork(false); }
  };
  const release = async () => {
    if (!local || !confirm('Lepas printer Bluetooth dari tablet ini? Struk berikutnya tidak akan dicetak lewat Bluetooth.')) return;
    const ok = await run(() => api.patch(`/printers/${local.serverPrinterId}`, { isActive: false }), 'Printer Bluetooth dilepas');
    if (ok) { setLocalBt(null); setLocal(null); window.dispatchEvent(new Event('resto-bt-changed')); }
  };

  return (
    <fieldset className="mb-4 rounded-xl border border-slate-200 p-3">
      <legend className="px-1 text-sm font-semibold">Printer Bluetooth (tablet ini)</legend>
      {local ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-auto text-sm"><b>{local.name}</b> <span className="text-slate-500">· {local.address}</span><br /><span className="text-slate-600">Tablet ini mencetak semua struk kasir. Aplikasi harus terbuka dan sudah masuk (login).</span></div>
          <button className="btn btn-ghost !min-h-10" disabled={work || busy} onClick={directTest}>Tes langsung</button>
          <button className="btn btn-ghost !min-h-10" disabled={work || busy} onClick={release}>Lepas</button>
        </div>
      ) : paired === null ? (
        <div>
          <p className="mb-2 text-sm text-slate-600">Pasangkan printer lebih dulu di <b>Pengaturan Android &gt; Bluetooth</b> (PIN umumnya 0000 atau 1234), lalu cari di sini. Hanya printer Bluetooth Classic (SPP) yang didukung.</p>
          <button className="btn btn-primary" disabled={work} onClick={search}>{work ? 'Mencari…' : 'Cari printer yang sudah dipasangkan'}</button>
        </div>
      ) : paired.length === 0 ? (
        <p className="text-sm text-amber-800">Belum ada perangkat Bluetooth yang dipasangkan. Pasangkan printer di Pengaturan Android, lalu cari lagi. <button className="btn btn-ghost !min-h-8 !px-3" onClick={search}>Cari lagi</button></p>
      ) : (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
          <select aria-label="Printer Bluetooth" className="rounded-lg border border-slate-300 p-2" value={pick} onChange={(e) => setPick(e.target.value)}>
            {paired.map((d) => <option key={d.address} value={d.address}>{d.name}</option>)}
          </select>
          <input aria-label="Nama printer" className="rounded-lg border border-slate-300 p-2" value={name} onChange={(e) => setName(e.target.value)} />
          <select aria-label="Lebar kertas Bluetooth" className="rounded-lg border border-slate-300 p-2" value={paper} onChange={(e) => setPaper(e.target.value)}>
            <option value="80">Kertas 80 mm</option><option value="58">Kertas 58 mm</option>
          </select>
          <button className="btn btn-primary col-span-full" disabled={work || !pick || !name.trim()} onClick={register}>Daftarkan di tablet ini</button>
        </div>
      )}
    </fieldset>
  );
}

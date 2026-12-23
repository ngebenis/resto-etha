import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { startRealtime, type KitchenTicket } from '@resto/api-client';
import { WS_EVENTS } from '@resto/shared';
import { api, apiBase, errMsg } from './lib/api';
import { useApp } from './lib/store';
import './index.css';

const NEXT = { NEW: ['PREPARING', 'Mulai masak'], PREPARING: ['READY', 'Siap'], READY: ['SERVED', 'Disajikan'] } as const;
const LABEL: Record<string, string> = { NEW: 'BARU', PREPARING: 'DIMASAK', READY: 'SIAP', SERVED: 'DISAJIKAN', CANCELLED: 'DIBATALKAN' };
const COLOR: Record<string, string> = { NEW: 'bg-slate-700', PREPARING: 'bg-amber-600', READY: 'bg-emerald-700', SERVED: 'bg-slate-500', CANCELLED: 'bg-red-700' };

function age(iso: string, now: number) {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  return m < 1 ? '<1 mnt' : `${m} mnt`;
}

function Login() {
  const login = useApp((s) => s.login);
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [err, setErr] = useState('');
  return (
    <form className="mx-auto mt-24 w-full max-w-sm space-y-3 rounded-2xl bg-slate-800 p-6" onSubmit={async (e) => { e.preventDefault(); try { await login(u, p); } catch (x) { setErr(errMsg(x)); } }}>
      <img src="/logo.png" alt="Santiga Seafood Abeng" className="h-16 w-auto rounded-lg bg-white p-2" />
      <h1 className="text-2xl font-bold">Santiga Seafood Abeng — Dapur</h1>
      <input className="w-full rounded-xl bg-white p-3 text-lg text-slate-900 placeholder:text-slate-500" placeholder="Username" value={u} onChange={(e) => setU(e.target.value)} autoCapitalize="none" />
      <input className="w-full rounded-xl bg-white p-3 text-lg text-slate-900 placeholder:text-slate-500" placeholder="Password" type="password" value={p} onChange={(e) => setP(e.target.value)} />
      {err && <p role="alert" className="text-red-300">⚠ {err}</p>}
      <button className="btn btn-primary w-full">Masuk</button>
    </form>
  );
}

function Board() {
  const { logout, conn, setConn, tick, bump, fail, can } = useApp();
  const [tickets, setTickets] = useState<KitchenTicket[]>([]);
  const [now, setNow] = useState(Date.now());
  const canUpdate = can('kitchen.update');
  const [stations, setStations] = useState<{ id: string; name: string }[]>([]);
  const [stationId, setStationId] = useState<string>(() => localStorage.getItem('resto.kdsStation') ?? '');
  useEffect(() => { void api.get<{ id: string; name: string }[]>('/kitchen/stations').then(setStations).catch(() => undefined); }, [tick]);
  const pickStation = (id: string) => { setStationId(id); if (id) localStorage.setItem('resto.kdsStation', id); else localStorage.removeItem('resto.kdsStation'); };
  const stationName = stations.find((x) => x.id === stationId)?.name ?? (stationId && stations.length ? null : undefined);
  const load = useCallback(() => api.get<KitchenTicket[]>(`/kitchen/tickets${stationId ? `?stationId=${stationId}` : ''}`).then(setTickets).catch(() => undefined), [stationId]);
  useEffect(() => { void load(); }, [load, tick]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 20000); return () => clearInterval(t); }, []);
  useEffect(() => startRealtime({ baseUrl: apiBase, getToken: () => api.accessToken, events: Object.values(WS_EVENTS), onEvent: bump, onState: setConn, onResync: bump }), [bump, setConn]);

  const advance = async (id: string, status: string) => {
    try { await api.patch(`/kitchen/items/${id}/status`, { status }); void load(); } catch (e) { fail(e); }
  };
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-slate-700 px-4 py-2">
        <img src="/logo.png" alt="Santiga Seafood Abeng" className="h-8 w-auto rounded bg-white px-2 py-1" />
        <strong className="text-xl">{stationId ? (stationName ?? 'Stasiun') : 'Semua stasiun'}</strong>
        {stations.length > 1 && (
          <div role="tablist" aria-label="Stasiun dapur" className="flex gap-2">
            {[{ id: '', name: 'Semua' }, ...stations].map((x) => <button key={x.id || 'all'} role="tab" aria-selected={stationId === x.id} onClick={() => pickStation(x.id)} className={`rounded-lg px-3 py-1 text-sm font-semibold ${stationId === x.id ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-200'}`}>{x.name}</button>)}
          </div>
        )}
        <span className={`rounded-full px-3 py-1 text-sm ${conn === 'online' ? 'bg-emerald-700' : 'bg-red-700'}`}>{conn === 'online' ? 'Online' : 'Offline — memuat ulang berkala'}</span>
        <span className="ml-auto text-slate-400">{tickets.length} tiket</span>
        <button className="btn btn-ghost !min-h-10 !bg-slate-800 !text-white" onClick={() => logout()}>Keluar</button>
      </header>
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3">
        {tickets.length === 0 && <p className="m-auto text-2xl text-slate-500">Tidak ada pesanan</p>}
        {tickets.map((t) => (
          <section key={t.id} className={`flex w-80 shrink-0 flex-col rounded-2xl border-2 bg-slate-800 ${t.additional ? 'border-amber-400' : 'border-slate-600'}`}>
            <div className="flex items-baseline justify-between border-b border-slate-600 p-3">
              <div><span className="text-3xl font-bold">Meja {t.tableLabel ?? t.tableNumber ?? '—'}</span>{t.additional && <span className="ml-2 rounded bg-amber-400 px-2 py-0.5 text-sm font-bold text-slate-900">TAMBAHAN #{t.batchNo}</span>}</div>
              <span className="text-slate-300">{age(t.createdAt, now)}</span>
            </div>
            <ul className="flex-1 space-y-2 overflow-y-auto p-3">
              {t.items.map((i) => (
                <li key={i.id} className={`rounded-xl p-2 ${i.status === 'CANCELLED' ? 'bg-red-950' : 'bg-slate-700'}`}>
                  <div className={`text-xl font-semibold ${i.status === 'CANCELLED' || i.status === 'SERVED' ? 'line-through opacity-70' : ''}`}>{i.quantity}× {i.name}</div>
                  {i.modifiers.map((m) => <div key={m} className="text-slate-300">+ {m}</div>)}
                  {i.note && <div className="font-medium text-amber-300">📝 {i.note}</div>}
                  {i.status === 'CANCELLED' && <div className="font-bold text-red-300">⚠ DIBATALKAN — {i.cancelReason}</div>}
                  <div className="mt-1 flex items-center gap-2">
                    <span className={`rounded px-2 py-0.5 text-sm font-bold ${COLOR[i.status]}`}>{LABEL[i.status]}</span>
                    {canUpdate && i.status in NEXT && (
                      <button className="btn btn-primary ml-auto !min-h-11" onClick={() => advance(i.id, NEXT[i.status as keyof typeof NEXT][0])}>{NEXT[i.status as keyof typeof NEXT][1]}</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function App() {
  const { me, booting, boot } = useApp();
  useEffect(() => { void boot(); }, [boot]);
  if (booting) return null;
  return <div className="h-full bg-slate-900 text-white">{me ? <Board /> : <Login />}</div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

import { FormEvent, useState } from 'react';
import { apiBase, errMsg, getServerUrl, isNative, normalizeServerUrl, setServerUrl } from '../lib/api';
import { useApp } from '../lib/store';

/** Alamat server API untuk tablet Android. Diuji lewat /health sebelum disimpan. */
function ServerSettings() {
  const [open, setOpen] = useState(isNative && !getServerUrl());
  const [v, setV] = useState(getServerUrl() ?? '');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const url = normalizeServerUrl(v);
    if (!url) { setMsg('Alamat tidak valid. Contoh: 192.168.1.10:3000'); return; }
    setBusy(true); setMsg('');
    try {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(`${url}/api/v1/health`, { signal: ctrl.signal }); clearTimeout(t);
      const j = (await r.json()) as { success?: boolean };
      if (!r.ok || !j.success) throw new Error('bukan server Resto Etha');
      setServerUrl(url); location.reload();
    } catch { setMsg(`Tidak dapat terhubung ke ${url}. Periksa alamat, Wi-Fi, dan bahwa server menyala.`); } finally { setBusy(false); }
  };
  return (
    <div className="border-t border-slate-200 pt-3 text-sm">
      <button type="button" className="text-sky-800 underline" aria-expanded={open} onClick={() => setOpen(!open)}>Alamat server</button>
      <span className="ml-2 text-slate-500">{apiBase || 'belum diatur'}</span>
      {open && (
        <div className="mt-2 space-y-2">
          <input aria-label="Alamat server" className="w-full rounded-xl border border-slate-300 p-3" placeholder="192.168.1.10:3000" inputMode="url" autoCapitalize="none" value={v} onChange={(e) => setV(e.target.value)} />
          {msg && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-700">⚠ {msg}</p>}
          <button type="button" className="btn btn-ghost w-full" disabled={busy || !v.trim()} onClick={() => void save()}>{busy ? 'Memeriksa…' : 'Simpan & hubungkan'}</button>
        </div>
      )}
    </div>
  );
}

export function Login() {
  const login = useApp((s) => s.login);
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await login(u, p);
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full items-center justify-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <div>
          <img src="/logo.png" alt="Santiga Seafood Abeng" className="mb-2 h-16 w-auto" />
          <h1 className="text-2xl font-bold">Santiga Seafood Abeng — POS</h1>
          <p className="text-slate-500">Masuk untuk memulai</p>
        </div>
        <input className="w-full rounded-xl border border-slate-300 p-3 text-lg" placeholder="Username" autoCapitalize="none" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} />
        <input className="w-full rounded-xl border border-slate-300 p-3 text-lg" placeholder="Password" type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">⚠ {err}</p>}
        <button className="btn btn-primary w-full" disabled={busy || !u || !p || !apiBase}>{busy ? 'Masuk…' : 'Masuk'}</button>
        <ServerSettings />
      </form>
    </div>
  );
}

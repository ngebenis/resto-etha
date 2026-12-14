import { FormEvent, useState } from 'react';
import { errMsg } from '../lib/api';
import { useApp } from '../lib/store';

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
          <h1 className="text-2xl font-bold">Resto Etha POS</h1>
          <p className="text-slate-500">Masuk untuk memulai</p>
        </div>
        <input className="w-full rounded-xl border border-slate-300 p-3 text-lg" placeholder="Username" autoCapitalize="none" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} />
        <input className="w-full rounded-xl border border-slate-300 p-3 text-lg" placeholder="Password" type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">⚠ {err}</p>}
        <button className="btn btn-primary w-full" disabled={busy || !u || !p}>{busy ? 'Masuk…' : 'Masuk'}</button>
      </form>
    </div>
  );
}

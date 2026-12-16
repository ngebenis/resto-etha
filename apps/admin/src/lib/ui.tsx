import { ReactNode, useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { useApp } from './store';

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-label={title}>
      <div className="card max-h-full w-full max-w-xl overflow-auto p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xl font-bold">{title}</h2>
          <button className="btn btn-ghost" onClick={onClose} aria-label="Tutup">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Toast() {
  const t = useApp((s) => s.toast);
  if (!t) return null;
  return <div role="status" className={`fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl px-5 py-3 text-white shadow-lg ${t.kind === 'ok' ? 'bg-emerald-700' : 'bg-red-700'}`}>{t.kind === 'ok' ? '✓ ' : '⚠ '}{t.msg}</div>;
}

/** Muat data dari API; muat ulang saat `reload()` dipanggil. */
export function useLoad<T>(path: string) {
  const fail = useApp((s) => s.fail);
  const [data, setData] = useState<T | null>(null);
  const reload = useCallback(async () => { try { setData(await api.get<T>(path)); } catch (e) { fail(e); } }, [path, fail]);
  useEffect(() => { void reload(); }, [reload]);
  return [data, reload] as const;
}

/** Jalankan aksi, tampilkan notifikasi, lalu muat ulang. Mengembalikan true bila berhasil. */
export function useAct(reload: () => Promise<void>) {
  const { fail, notify } = useApp();
  return async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); notify(ok); await reload(); return true; } catch (e) { fail(e); return false; }
  };
}

export const rp = (n: number) => `Rp${Math.round(n).toLocaleString('id-ID')}`;
export const num = (s: string) => Number(s.replace(/\D/g, ''));

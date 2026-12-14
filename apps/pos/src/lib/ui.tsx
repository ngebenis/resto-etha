import { ReactNode, useState } from 'react';
import { useApp } from './store';

export function Modal({ title, onClose, children, wide }: { title: string; onClose?: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4">
      <div className={`card max-h-full w-full overflow-auto p-5 ${wide ? 'max-w-3xl' : 'max-w-md'}`}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xl font-bold">{title}</h2>
          {onClose && (
            <button className="btn btn-ghost !min-h-10 !px-3" onClick={onClose} aria-label="Tutup">
              ✕
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

export function TextPrompt({ title, label, confirmText, minLength = 3, onSubmit, onClose, initial = '' }:
  { title: string; label: string; confirmText: string; minLength?: number; onSubmit: (v: string) => Promise<void> | void; onClose: () => void; initial?: string }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <label className="mb-1 block text-sm text-slate-600">{label}</label>
      <input autoFocus className="mb-4 w-full rounded-xl border border-slate-300 p-3 text-lg" value={v} onChange={(e) => setV(e.target.value)} />
      <button
        className="btn btn-primary w-full"
        disabled={busy || v.trim().length < minLength}
        onClick={async () => {
          setBusy(true);
          try {
            await onSubmit(v.trim());
          } finally {
            setBusy(false);
          }
        }}
      >
        {confirmText}
      </button>
    </Modal>
  );
}

export function Toast() {
  const t = useApp((s) => s.toast);
  if (!t) return null;
  return (
    <div role="status" className={`fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl px-5 py-3 text-white shadow-lg ${t.kind === 'ok' ? 'bg-emerald-700' : 'bg-red-700'}`}>
      {t.kind === 'ok' ? '✓ ' : '⚠ '}
      {t.msg}
    </div>
  );
}

const CONN_LABEL = { online: ['Online', 'bg-emerald-600'], offline: ['Offline — mencoba menyambung', 'bg-red-600'], connecting: ['Menyambung…', 'bg-amber-500'] } as const;
export function ConnBadge() {
  const conn = useApp((s) => s.conn);
  const [label, color] = CONN_LABEL[conn];
  return (
    <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium text-white ${color}`}>
      <span className="h-2 w-2 rounded-full bg-white" />
      {label}
    </span>
  );
}

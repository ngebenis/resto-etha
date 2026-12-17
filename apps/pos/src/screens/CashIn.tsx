import { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal, TextPrompt } from '../lib/ui';

interface Account { id: string; name: string; isActive: boolean; bookBalance: number }
interface CashOut { id: string; cashSessionId: string; kind: 'BANK_DEPOSIT' | 'OWNER_WITHDRAWAL'; amount: number; description: string; status: string; bankAccountName: string | null }
interface Movement { cashSessionId: string; createdByName: string; id: string; kind: string; amount: number; description: string; status: string; bankAccountName: string | null; createdAt: string }
const OUT_KIND: Record<string, string> = { BANK_DEPOSIT: 'Setor ke rekening', OWNER_WITHDRAWAL: 'Penarikan owner' };
const KIND: Record<string, string> = { ATM_WITHDRAWAL: 'Tarik tunai ATM', OWNER_CAPITAL: 'Modal dari owner', OTHER_IN: 'Uang masuk lainnya' };

interface Req { id: string; kind: 'MOVEMENT' | 'OUT'; amount: number; description: string; entryKind: string; requestedByName: string }
/** Uang masuk ke laci di luar penjualan (mis. tarik ATM untuk gaji/belanja cash). Bukan penjualan. */
export function CashInModal({ shiftId, onClose }: { shiftId: string; onClose: () => void }) {
  const { can, fail, notify, tick } = useApp();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [moves, setMoves] = useState<Movement[]>([]);
  const [f, setF] = useState({ kind: 'ATM_WITHDRAWAL', accountId: '', amount: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [voidId, setVoidId] = useState<string | null>(null);
  const [outs, setOuts] = useState<CashOut[]>([]);
  const [o, setO] = useState({ kind: 'BANK_DEPOSIT', accountId: '', amount: '', description: '' });
  const [voidOutId, setVoidOutId] = useState<string | null>(null);
  const [reqs, setReqs] = useState<Req[]>([]);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setReqs(await api.get<Req[]>('/cash/approvals?status=PENDING_APPROVAL'));
      const [m, a, ou] = await Promise.all([api.get<Movement[]>('/cash/movements'), can('bank.view') ? api.get<Account[]>('/bank/accounts') : Promise.resolve([] as Account[]), api.get<CashOut[]>(`/cash/outs?sessionId=${shiftId}`)]);
      setOuts(ou); setMoves(m); setAccounts(a.filter((x) => x.isActive));
    } catch (e) { fail(e); }
  }, [shiftId, can, fail]);
  useEffect(() => { void load(); }, [load, tick]);
  const amount = Number(f.amount.replace(/\D/g, ''));
  const atm = f.kind === 'ATM_WITHDRAWAL';
  const acc = accounts.find((a) => a.id === f.accountId);
  const valid = amount > 0 && f.description.trim().length >= 3 && (!atm || f.accountId);
  const submit = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ status?: string }>('/cash/movements', { id: uuid(), cashSessionId: shiftId, kind: f.kind, amount, description: f.description.trim(), ...(atm ? { bankAccountId: f.accountId } : {}) });
      notify(res?.status === 'PENDING_APPROVAL' ? 'Nominal di atas batas: menunggu persetujuan' : 'Uang masuk laci dicatat'); setF({ ...f, amount: '', description: '' }); await load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="Uang masuk / keluar laci" onClose={onClose} wide>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Cash-in menambah uang di laci shift ini, <strong>bukan penjualan</strong>. Tarik ATM otomatis mengurangi saldo rekening di buku bank.</p>
      <fieldset className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-semibold">Catat uang masuk</legend>
        <select aria-label="Jenis cash-in" className="rounded-lg border border-slate-300 p-2" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {atm
          ? <select aria-label="Rekening ditarik" className="rounded-lg border border-slate-300 p-2" value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}>
              <option value="">{accounts.length ? 'Pilih rekening…' : 'Belum ada rekening'}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          : <span className="self-center text-sm text-slate-500">Tanggal: hari ini</span>}
        <input aria-label="Nilai cash-in (Rp)" className="rounded-lg border border-slate-300 p-2" placeholder="Nilai (Rp)" inputMode="numeric" value={f.amount ? new Intl.NumberFormat('id-ID').format(amount) : ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <input aria-label="Keterangan cash-in" className="rounded-lg border border-slate-300 p-2" placeholder="Keterangan (mis. untuk gaji)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        {atm && acc && <p className="col-span-2 text-sm text-slate-600">Saldo buku rekening: {formatRupiah(acc.bookBalance)}</p>}
        <button className="btn btn-primary col-span-2" disabled={!valid || busy} onClick={submit}>{busy ? 'Menyimpan…' : 'Simpan cash-in'}</button>
      </fieldset>
      <fieldset className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-semibold">Uang keluar laci (setor / penarikan owner)</legend>
        <select aria-label="Jenis uang keluar" className="rounded-lg border border-slate-300 p-2" value={o.kind} onChange={(e) => setO({ ...o, kind: e.target.value })}>
          {Object.entries(OUT_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {o.kind === 'BANK_DEPOSIT'
          ? <select aria-label="Rekening tujuan setor" className="rounded-lg border border-slate-300 p-2" value={o.accountId} onChange={(e) => setO({ ...o, accountId: e.target.value })}>
              <option value="">{accounts.length ? 'Pilih rekening…' : 'Belum ada rekening'}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          : <span className="self-center text-sm text-slate-500">Uang dibawa owner, bukan biaya</span>}
        <input aria-label="Nilai uang keluar (Rp)" className="rounded-lg border border-slate-300 p-2" placeholder="Nilai (Rp)" inputMode="numeric" value={o.amount ? new Intl.NumberFormat('id-ID').format(Number(o.amount.replace(/\D/g, ''))) : ''} onChange={(e) => setO({ ...o, amount: e.target.value })} />
        <input aria-label="Keterangan uang keluar" className="rounded-lg border border-slate-300 p-2" placeholder="Keterangan" value={o.description} onChange={(e) => setO({ ...o, description: e.target.value })} />
        <button className="btn btn-primary col-span-2" disabled={busy || Number(o.amount.replace(/\D/g, '')) <= 0 || o.description.trim().length < 3 || (o.kind === 'BANK_DEPOSIT' && !o.accountId)} onClick={async () => {
          setBusy(true);
          try { const res = await api.post<{ status?: string }>('/cash/outs', { id: uuid(), cashSessionId: shiftId, kind: o.kind, amount: Number(o.amount.replace(/\D/g, '')), description: o.description.trim(), ...(o.kind === 'BANK_DEPOSIT' ? { bankAccountId: o.accountId } : {}) }); notify(res?.status === 'PENDING_APPROVAL' ? 'Nominal di atas batas: menunggu persetujuan' : 'Uang keluar laci dicatat'); setO({ ...o, amount: '', description: '' }); await load(); } catch (e) { fail(e); } finally { setBusy(false); }
        }}>Simpan uang keluar</button>
        <ul className="col-span-2 space-y-1 text-sm">
          {outs.map((x) => <li key={x.id} className={`flex justify-between rounded-lg border p-2 ${x.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}><span>{OUT_KIND[x.kind]} · {x.description}{x.bankAccountName ? ` (${x.bankAccountName})` : ''}</span>
            <span className="flex items-center gap-2">-{formatRupiah(x.amount)}{x.status === 'POSTED' && <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => setVoidOutId(x.id)}>Batalkan</button>}</span></li>)}
        </ul>
      </fieldset>
      {reqs.length > 0 && (
        <section className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <h3 className="mb-1 font-semibold text-amber-900">Menunggu persetujuan (belum memengaruhi kas)</h3>
          <ul className="space-y-1 text-sm">
            {reqs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-white p-2">
                <span className="mr-auto">{(r.kind === 'OUT' ? OUT_KIND : KIND)[r.entryKind] ?? r.entryKind} · {r.description} · oleh {r.requestedByName}</span>
                <strong>{formatRupiah(r.amount)}</strong>
                {can('cash.approve') && <>
                  <button className="btn btn-primary !min-h-9 !px-3 text-sm" onClick={async () => { try { await api.post(`/cash/approvals/${r.id}/approve`); notify('Permintaan disetujui'); await load(); } catch (e) { fail(e); } }}>Setujui</button>
                  <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setRejectId(r.id)}>Tolak</button>
                </>}
              </li>))}
          </ul>
        </section>)}
      <h3 className="mb-1 font-semibold">Cash-in shift ini</h3>
      <ul className="space-y-1 text-sm">
        {moves.filter((m) => m.cashSessionId === shiftId).map((m) => <li key={m.id} className={`flex justify-between rounded-lg border p-2 ${m.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}><span>{KIND[m.kind] ?? m.kind} · {m.description}{m.bankAccountName ? ` (${m.bankAccountName})` : ''}</span><span className="flex items-center gap-2">{formatRupiah(m.amount)}{m.status === 'POSTED' && <button className="btn btn-ghost !min-h-9 text-sm" onClick={() => setVoidId(m.id)}>Batalkan</button>}</span></li>)}
        {!moves.some((m) => m.cashSessionId === shiftId) && <li className="text-slate-500">Belum ada cash-in.</li>}
      </ul>
      {moves.some((m) => m.cashSessionId !== shiftId) && <>
        <h3 className="mb-1 mt-4 font-semibold">Riwayat shift sebelumnya <span className="text-sm font-normal text-slate-500">(hanya lihat)</span></h3>
        <ul className="space-y-1 text-sm">
          {moves.filter((m) => m.cashSessionId !== shiftId).slice(0, 30).map((m) => <li key={m.id} className={`flex justify-between rounded-lg border p-2 ${m.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
            <span>{new Date(m.createdAt).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short' })} · {KIND[m.kind] ?? m.kind} · {m.description} · {m.createdByName}</span><span>{formatRupiah(m.amount)}</span></li>)}
        </ul></>}
      {rejectId && <TextPrompt title="Tolak permintaan" label="Alasan" confirmText="Tolak" onClose={() => setRejectId(null)}
        onSubmit={async (reason) => { try { await api.post(`/cash/approvals/${rejectId}/reject`, { reason }); notify('Permintaan ditolak'); setRejectId(null); await load(); } catch (e) { fail(e); } }} />}
      {voidOutId && (
        <TextPrompt title="Batalkan uang keluar" label="Alasan pembatalan (uang kembali ke laci; setor dibatalkan di rekening)" confirmText="Batalkan" onClose={() => setVoidOutId(null)}
          onSubmit={async (reason) => {
            try { await api.post(`/cash/outs/${voidOutId}/void`, { reason }); notify('Uang keluar dibatalkan'); setVoidOutId(null); await load(); } catch (e) { fail(e); }
          }} />
      )}
      {voidId && (
        <TextPrompt title="Batalkan cash-in" label="Alasan pembatalan (uang dikeluarkan lagi dari laci; tarik ATM dikembalikan ke saldo rekening)" confirmText="Batalkan cash-in" onClose={() => setVoidId(null)}
          onSubmit={async (reason) => {
            try { await api.post(`/cash/movements/${voidId}/void`, { reason }); notify('Cash-in dibatalkan'); setVoidId(null); await load(); } catch (e) { fail(e); }
          }} />
      )}
    </Modal>
  );
}

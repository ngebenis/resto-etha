import { useState } from 'react';
import { uuid as randomId } from '@resto/api-client';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { rp, useAct, useLoad } from '../lib/ui';
import { BankImport } from './BankImport';

interface Account { id: string; name: string; bankName: string | null; accountHint: string | null; openingBalance: number; openingDate: string; isActive: boolean; bookBalance: number; lastReconciliation: { statementDate: string; statementBalance: number; difference: number } | null }
interface Entry { id: string; accountName: string; date: string; kind: string; direction: 'IN' | 'OUT'; amount: number; description: string; reference: string | null; status: string; voidReason: string | null; cashMovementId: string | null }
interface CashOut { id: string; kind: string; amount: number; description: string; reference: string | null; status: string; voidReason: string | null; bankAccountName: string | null; createdAt: string; createdByName: string }
interface Req { id: string; kind: 'MOVEMENT' | 'OUT'; amount: number; description: string; entryKind: string; status: string; rejectReason: string | null; requestedAt: string; requestedByName: string; decidedByName: string | null }
interface OpenSession { id: string; openedByName: string; openedAt: string; expectedCash: number }
interface Movement { id: string; kind: string; amount: number; description: string; status: string; bankAccountName: string | null; createdAt: string; createdByName: string }
const KIND: Record<string, string> = { QRIS_SETTLEMENT: 'QRIS masuk', TRANSFER_IN: 'Transfer masuk', OTHER_IN: 'Masuk lainnya', ATM_WITHDRAWAL: 'Tarik tunai ATM', BANK_FEE: 'Biaya bank', TRANSFER_OUT: 'Transfer keluar', OTHER_OUT: 'Keluar lainnya', CASH_DEPOSIT: 'Setor tunai dari laci', OWNER_WITHDRAWAL: 'Penarikan owner' };
const MKIND: Record<string, string> = { ATM_WITHDRAWAL: 'Tarik tunai ATM', OWNER_CAPITAL: 'Modal dari owner', OTHER_IN: 'Lainnya' };
const OKIND: Record<string, string> = { BANK_DEPOSIT: 'Setor tunai ke rekening', OWNER_WITHDRAWAL: 'Penarikan owner' };
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const digits = (s: string) => Number(s.replace(/[^\d-]/g, '')) || 0;

export function Bank() {
  const can = useApp((s) => s.can);
  const manage = can('bank.manage');
  const [accounts, reloadA] = useLoad<Account[]>('/bank/accounts');
  const [entries, reloadE] = useLoad<Entry[]>('/bank/entries');
  const [sessions, reloadS] = useLoad<OpenSession[]>('/cash/open-sessions');
  const [reqs, reloadR] = useLoad<Req[]>('/cash/approvals');
  const [outs, reloadO] = useLoad<CashOut[]>('/cash/outs');
  const [ot, setOt] = useState({ sessionId: '', kind: 'BANK_DEPOSIT', accountId: '', amount: '', description: '', reference: '' });
  const [moves, reloadM] = useLoad<Movement[]>('/cash/movements');
  const reload = async () => { await Promise.all([reloadA(), reloadE(), reloadS(), reloadM()]); };
  const act = useAct(reload);
  const [acc, setAcc] = useState({ name: '', bankName: '', hint: '', opening: '', date: today() });
  const [ent, setEnt] = useState({ accountId: '', kind: 'QRIS_SETTLEMENT', date: today(), amount: '', description: '', reference: '' });
  const [rec, setRec] = useState<{ id: string; date: string; balance: string; note: string } | null>(null);
  const [mv, setMv] = useState({ sessionId: '', kind: 'ATM_WITHDRAWAL', accountId: '', amount: '', description: '' });
  const [result, setResult] = useState<string>('');
  const [lim, reloadLim] = useLoad<{ limit: number | null }>('/cash/settings');
  const [limIn, setLimIn] = useState('');
  const active = (accounts ?? []).filter((a) => a.isActive);
  const needNote = (r: NonNullable<typeof rec>) => { const a = (accounts ?? []).find((x) => x.id === r.id); return a && digits(r.balance) !== a.bookBalance; };

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold">Kas & Bank</h2>

      {can('cash.approve') && (
        <section className="card p-3">
          <h3 className="mb-1 font-semibold">Batas nominal cash-in dan uang keluar laci</h3>
          <p className="mb-2 text-sm text-slate-600">Saat ini: {lim?.limit == null ? 'tanpa batas' : `${rp(lim.limit)} per catatan`}. Di atas batas, hanya user dengan izin <code>cash.approve</code> (Owner/Manager) yang boleh mencatat cash-in, setor tunai, dan penarikan owner dari laci.</p>
          <div className="flex gap-2">
            <input aria-label="Batas nominal (Rp)" className="inp" placeholder="Batas (Rp), kosong = tanpa batas" value={limIn} onChange={(e) => setLimIn(e.target.value)} />
            <button className="btn btn-primary" onClick={async () => { if (await act(() => api.post('/cash/settings', { limit: limIn.trim() === '' ? null : digits(limIn) }), 'Batas disimpan')) { setLimIn(''); await reloadLim(); } }}>Simpan batas</button>
          </div>
        </section>
      )}

      {manage && <BankImport accounts={accounts ?? []} onDone={reload} />}

      <section>
        <h3 className="mb-2 text-lg font-semibold">Rekening bank</h3>
        <p className="mb-2 text-sm text-slate-600">Saldo buku = saldo awal + mutasi yang dicatat di sini. Cocokkan dengan saldo di mutasi bank lewat <strong>Cek saldo bank</strong>; selisih wajib diberi catatan.</p>
        <div className="card mb-3 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Rekening</th><th>Saldo awal</th><th>Saldo buku</th><th>Cek bank terakhir</th><th></th></tr></thead>
          <tbody>{(accounts ?? []).map((a) => (
            <tr key={a.id} className="border-b border-slate-100">
              <td className="p-3 font-semibold">{a.name}{a.accountHint && <span className="ml-1 text-slate-500">••{a.accountHint}</span>}{!a.isActive && <span className="ml-2 rounded bg-slate-200 px-2 text-xs">nonaktif</span>}</td>
              <td className="tabular-nums">{rp(a.openingBalance)} <span className="text-xs text-slate-500">({a.openingDate})</span></td>
              <td className="font-semibold tabular-nums">{rp(a.bookBalance)}</td>
              <td>{a.lastReconciliation ? <span className={a.lastReconciliation.difference === 0 ? 'text-emerald-700' : 'text-red-700'}>{a.lastReconciliation.statementDate}: {a.lastReconciliation.difference === 0 ? '✓ cocok' : `selisih ${rp(a.lastReconciliation.difference)}`}</span> : <span className="text-slate-500">belum pernah</span>}</td>
              <td className="space-x-2 p-2 text-right">{manage && <>
                <button className="btn btn-ghost" onClick={() => { setResult(''); setRec({ id: a.id, date: today(), balance: '', note: '' }); }}>Cek saldo bank</button>
                <button className="btn btn-ghost" onClick={() => void act(() => api.patch(`/bank/accounts/${a.id}`, { isActive: !a.isActive }), a.isActive ? 'Rekening dinonaktifkan' : 'Rekening diaktifkan')}>{a.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button></>}</td>
            </tr>))}</tbody></table>
          {accounts && accounts.length === 0 && <p className="p-4 text-slate-500">Belum ada rekening.</p>}</div>

        {rec && (
          <fieldset className="card mb-3 grid gap-2 p-3 md:grid-cols-4"><legend className="px-1 text-sm font-semibold">Cek saldo bank</legend>
            <input className="inp" type="date" aria-label="Tanggal mutasi bank" value={rec.date} max={today()} onChange={(e) => setRec({ ...rec, date: e.target.value })} />
            <input className="inp" aria-label="Saldo akhir menurut mutasi bank" placeholder="Saldo akhir di mutasi bank" inputMode="numeric" value={rec.balance} onChange={(e) => setRec({ ...rec, balance: e.target.value })} />
            <input className="inp md:col-span-2" aria-label="Catatan selisih" placeholder={needNote(rec) ? 'Catatan selisih (wajib)' : 'Catatan (opsional)'} value={rec.note} onChange={(e) => setRec({ ...rec, note: e.target.value })} />
            <div className="flex gap-2 md:col-span-4">
              <button className="btn btn-primary" disabled={!rec.balance.trim()} onClick={async () => {
                try {
                  const r = await api.post<{ bookBalance: number; difference: number; balanced: boolean }>(`/bank/accounts/${rec.id}/reconcile`, { statementDate: rec.date, statementBalance: digits(rec.balance), ...(rec.note.trim() ? { note: rec.note.trim() } : {}) });
                  setResult(r.balanced ? `✓ Cocok. Saldo buku ${rp(r.bookBalance)} sama dengan saldo bank.` : `⚠ Selisih ${rp(r.difference)} (bank − buku). Saldo buku ${rp(r.bookBalance)}. Periksa mutasi yang belum dicatat.`);
                  await reload(); setRec(null);
                } catch (e) { useApp.getState().fail(e); }
              }}>Simpan hasil cek</button>
              <button className="btn btn-ghost" onClick={() => setRec(null)}>Batal</button>
            </div>
          </fieldset>)}
        {result && <p role="status" className={`mb-3 rounded-lg p-3 ${result.startsWith('✓') ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>{result}</p>}

        {manage && (
          <fieldset className="card grid grid-cols-2 gap-2 p-3 md:grid-cols-6"><legend className="px-1 text-sm font-semibold">Tambah rekening</legend>
            <input className="inp" aria-label="Nama rekening" placeholder="Nama (mis. BCA Operasional)" value={acc.name} onChange={(e) => setAcc({ ...acc, name: e.target.value })} />
            <input className="inp" aria-label="Nama bank" placeholder="Bank (opsional)" value={acc.bankName} onChange={(e) => setAcc({ ...acc, bankName: e.target.value })} />
            <input className="inp" aria-label="4 digit terakhir" placeholder="4 digit akhir" maxLength={4} inputMode="numeric" value={acc.hint} onChange={(e) => setAcc({ ...acc, hint: e.target.value.replace(/\D/g, '') })} />
            <input className="inp" aria-label="Saldo awal rekening" placeholder="Saldo awal" inputMode="numeric" value={acc.opening} onChange={(e) => setAcc({ ...acc, opening: e.target.value })} />
            <input className="inp" type="date" aria-label="Tanggal saldo awal" value={acc.date} max={today()} onChange={(e) => setAcc({ ...acc, date: e.target.value })} />
            <button className="btn btn-primary" disabled={acc.name.trim().length < 2 || !acc.opening.trim()} onClick={async () => {
              if (await act(() => api.post('/bank/accounts', { name: acc.name.trim(), openingBalance: digits(acc.opening), openingDate: acc.date, ...(acc.bankName.trim() ? { bankName: acc.bankName.trim() } : {}), ...(acc.hint ? { accountHint: acc.hint } : {}) }), 'Rekening ditambahkan')) setAcc({ ...acc, name: '', bankName: '', hint: '', opening: '' });
            }}>Tambah</button>
          </fieldset>)}
      </section>

      <section>
        <h3 className="mb-2 text-lg font-semibold">Mutasi rekening</h3>
        {manage && active.length > 0 && (
          <fieldset className="card mb-3 grid grid-cols-2 gap-2 p-3 md:grid-cols-6"><legend className="px-1 text-sm font-semibold">Catat mutasi (selain tarik ATM — tarik ATM dicatat lewat Uang masuk laci di bawah)</legend>
            <select className="inp" aria-label="Rekening mutasi" value={ent.accountId || active[0].id} onChange={(e) => setEnt({ ...ent, accountId: e.target.value })}>{active.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
            <select className="inp" aria-label="Jenis mutasi" value={ent.kind} onChange={(e) => setEnt({ ...ent, kind: e.target.value })}>{['QRIS_SETTLEMENT', 'TRANSFER_IN', 'OTHER_IN', 'BANK_FEE', 'TRANSFER_OUT', 'OTHER_OUT', 'OWNER_WITHDRAWAL'].map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select>
            <input className="inp" type="date" aria-label="Tanggal mutasi" value={ent.date} max={today()} onChange={(e) => setEnt({ ...ent, date: e.target.value })} />
            <input className="inp" aria-label="Nominal mutasi" placeholder="Nominal" inputMode="numeric" value={ent.amount} onChange={(e) => setEnt({ ...ent, amount: e.target.value })} />
            <input className="inp" aria-label="Keterangan mutasi" placeholder="Keterangan" value={ent.description} onChange={(e) => setEnt({ ...ent, description: e.target.value })} />
            <button className="btn btn-primary" disabled={digits(ent.amount) <= 0 || ent.description.trim().length < 3} onClick={async () => {
              if (await act(() => api.post('/bank/entries', { id: randomId(), bankAccountId: ent.accountId || active[0].id, date: ent.date, kind: ent.kind, amount: digits(ent.amount), description: ent.description.trim() }), 'Mutasi dicatat')) setEnt({ ...ent, amount: '', description: '' });
            }}>Catat</button>
          </fieldset>)}
        <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Tanggal</th><th>Rekening</th><th>Jenis</th><th>Keterangan</th><th className="text-right">Masuk</th><th className="text-right">Keluar</th><th></th></tr></thead>
          <tbody>{(entries ?? []).map((e) => (
            <tr key={e.id} className={`border-b border-slate-100 ${e.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
              <td className="p-3">{e.date}</td><td>{e.accountName}</td><td>{KIND[e.kind] ?? e.kind}</td><td>{e.description}{e.status === 'VOIDED' && e.voidReason ? ` (batal: ${e.voidReason})` : ''}</td>
              <td className="text-right tabular-nums">{e.direction === 'IN' ? rp(e.amount) : ''}</td><td className="text-right tabular-nums">{e.direction === 'OUT' ? rp(e.amount) : ''}</td>
              <td className="p-2 text-right">{manage && e.status === 'POSTED' && !e.cashMovementId && <button className="btn btn-ghost" onClick={() => { const reason = prompt('Alasan membatalkan mutasi ini?'); if (reason && reason.trim().length >= 3) void act(() => api.post(`/bank/entries/${e.id}/void`, { reason: reason.trim() }), 'Mutasi dibatalkan'); }}>Batalkan</button>}</td>
            </tr>))}</tbody></table>
          {entries && entries.length === 0 && <p className="p-4 text-slate-500">Belum ada mutasi.</p>}</div>
      </section>

      {can('cash.movement') && (
        <section>
          <h3 className="mb-2 text-lg font-semibold">Uang masuk laci (cash-in)</h3>
          <p className="mb-2 text-sm text-slate-600">Dicatat ke shift yang sedang terbuka dan ikut dihitung sebagai kas seharusnya saat tutup shift. <strong>Tarik tunai ATM</strong> otomatis mengurangi rekening yang dipilih pada hari ini.</p>
          {sessions && sessions.length === 0 ? <p className="rounded-lg bg-amber-50 p-3 text-amber-900">Tidak ada shift yang terbuka. Kasir harus membuka shift dulu.</p> : (
            <fieldset className="card mb-3 grid grid-cols-2 gap-2 p-3 md:grid-cols-6"><legend className="px-1 text-sm font-semibold">Catat uang masuk</legend>
              <select className="inp" aria-label="Shift tujuan" value={mv.sessionId || sessions?.[0]?.id || ''} onChange={(e) => setMv({ ...mv, sessionId: e.target.value })}>{(sessions ?? []).map((s) => <option key={s.id} value={s.id}>{s.openedByName} (kas {rp(s.expectedCash)})</option>)}</select>
              <select className="inp" aria-label="Jenis uang masuk" value={mv.kind} onChange={(e) => setMv({ ...mv, kind: e.target.value })}>{Object.entries(MKIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              {mv.kind === 'ATM_WITHDRAWAL' ? <select className="inp" aria-label="Rekening ditarik" value={mv.accountId || active[0]?.id || ''} onChange={(e) => setMv({ ...mv, accountId: e.target.value })}>{active.length === 0 && <option value="">(belum ada rekening)</option>}{active.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select> : <span />}
              <input className="inp" aria-label="Nominal uang masuk" placeholder="Nominal" inputMode="numeric" value={mv.amount} onChange={(e) => setMv({ ...mv, amount: e.target.value })} />
              <input className="inp" aria-label="Keterangan uang masuk" placeholder="Untuk apa (mis. gaji karyawan)" value={mv.description} onChange={(e) => setMv({ ...mv, description: e.target.value })} />
              <button className="btn btn-primary" disabled={digits(mv.amount) <= 0 || mv.description.trim().length < 3 || !(mv.sessionId || sessions?.[0]?.id) || (mv.kind === 'ATM_WITHDRAWAL' && !(mv.accountId || active[0]?.id))} onClick={async () => {
                if (await act(() => api.post('/cash/movements', { id: randomId(), cashSessionId: mv.sessionId || sessions![0].id, kind: mv.kind, amount: digits(mv.amount), description: mv.description.trim(), ...(mv.kind === 'ATM_WITHDRAWAL' ? { bankAccountId: mv.accountId || active[0].id } : {}) }), 'Uang masuk laci dicatat')) setMv({ ...mv, amount: '', description: '' });
              }}>Catat</button>
            </fieldset>)}
          <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Waktu</th><th>Jenis</th><th>Keterangan</th><th>Rekening</th><th className="text-right">Nilai</th><th>Pencatat</th><th></th></tr></thead>
            <tbody>{(moves ?? []).map((m) => (
              <tr key={m.id} className={`border-b border-slate-100 ${m.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
                <td className="p-3">{new Date(m.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' })}</td><td>{MKIND[m.kind] ?? m.kind}</td><td>{m.description}</td><td>{m.bankAccountName ?? '—'}</td>
                <td className="text-right tabular-nums">{rp(m.amount)}</td><td>{m.createdByName}</td>
                <td className="p-2 text-right">{m.status === 'POSTED' && <button className="btn btn-ghost" onClick={() => { const reason = prompt('Alasan membatalkan uang masuk ini? (hanya bisa selama shift terbuka)'); if (reason && reason.trim().length >= 3) void act(() => api.post(`/cash/movements/${m.id}/void`, { reason: reason.trim() }), 'Uang masuk dibatalkan'); }}>Batalkan</button>}</td>
              </tr>))}</tbody></table>
            {moves && moves.length === 0 && <p className="p-4 text-slate-500">Belum ada uang masuk laci.</p>}</div>
        </section>
      )}

      {can('cash.movement') && (
        <section>
          <h3 className="mb-2 text-lg font-semibold">Uang keluar laci (setor tunai / penarikan owner)</h3>
          <p className="mb-2 text-sm text-slate-600">Mengurangi kas seharusnya shift yang terbuka. <strong>Setor tunai</strong> otomatis menambah mutasi rekening tujuan; <strong>penarikan owner</strong> bukan biaya operasional.</p>
          {sessions && sessions.length === 0 ? <p className="rounded-lg bg-amber-50 p-3 text-amber-900">Tidak ada shift yang terbuka.</p> : (
            <fieldset className="card mb-3 grid grid-cols-2 gap-2 p-3 md:grid-cols-6"><legend className="px-1 text-sm font-semibold">Catat uang keluar</legend>
              <select className="inp" aria-label="Shift asal uang keluar" value={ot.sessionId || sessions?.[0]?.id || ''} onChange={(e) => setOt({ ...ot, sessionId: e.target.value })}>{(sessions ?? []).map((x) => <option key={x.id} value={x.id}>{x.openedByName}</option>)}</select>
              <select className="inp" aria-label="Jenis uang keluar" value={ot.kind} onChange={(e) => setOt({ ...ot, kind: e.target.value })}>{Object.entries(OKIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              {ot.kind === 'BANK_DEPOSIT' ? <select className="inp" aria-label="Rekening tujuan setoran" value={ot.accountId || active[0]?.id || ''} onChange={(e) => setOt({ ...ot, accountId: e.target.value })}>{active.length === 0 && <option value="">Belum ada rekening</option>}{active.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select> : <span />}
              <input className="inp" aria-label="Nominal uang keluar" placeholder="Nominal" inputMode="numeric" value={ot.amount} onChange={(e) => setOt({ ...ot, amount: e.target.value })} />
              <input className="inp" aria-label="Keterangan uang keluar" placeholder="Keterangan (min. 3 huruf)" value={ot.description} onChange={(e) => setOt({ ...ot, description: e.target.value })} />
              <button className="btn btn-primary" disabled={digits(ot.amount) <= 0 || ot.description.trim().length < 3 || !(ot.sessionId || sessions?.[0]?.id) || (ot.kind === 'BANK_DEPOSIT' && !(ot.accountId || active[0]?.id))} onClick={async () => {
                if (await act(() => api.post('/cash/outs', { id: randomId(), cashSessionId: ot.sessionId || sessions![0].id, kind: ot.kind, amount: digits(ot.amount), description: ot.description.trim(), ...(ot.kind === 'BANK_DEPOSIT' ? { bankAccountId: ot.accountId || active[0].id } : {}) }), 'Uang keluar dicatat')) { setOt({ ...ot, amount: '', description: '' }); void reloadO(); }
              }}>Catat</button>
            </fieldset>)}
          <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Waktu</th><th>Jenis</th><th>Keterangan</th><th>Rekening</th><th className="text-right">Nominal</th><th>Oleh</th><th /></tr></thead>
            <tbody>{(outs ?? []).map((o) => (
              <tr key={o.id} className={`border-b border-slate-100 ${o.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
                <td className="p-3">{new Date(o.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' })}</td><td>{OKIND[o.kind] ?? o.kind}</td><td>{o.description}{o.voidReason && ` (batal: ${o.voidReason})`}</td><td>{o.bankAccountName ?? '—'}</td>
                <td className="text-right tabular-nums">{rp(o.amount)}</td><td>{o.createdByName}</td>
                <td className="p-2 text-right">{o.status === 'POSTED' && <button className="btn btn-ghost" onClick={async () => { const reason = prompt('Alasan membatalkan uang keluar ini? (hanya bisa selama shift terbuka)'); if (reason && reason.trim().length >= 3 && await act(() => api.post(`/cash/outs/${o.id}/void`, { reason: reason.trim() }), 'Uang keluar dibatalkan')) void reloadO(); }}>Batalkan</button>}</td>
              </tr>))}</tbody></table>
            {outs && outs.length === 0 && <p className="p-4 text-slate-500">Belum ada uang keluar laci.</p>}</div>
        </section>
      )}

      {can('cash.movement') && (reqs ?? []).length > 0 && (
        <section>
          <h3 className="mb-2 text-lg font-semibold">Antrean persetujuan cash-in / uang keluar</h3>
          <p className="mb-2 text-sm text-slate-600">Nominal di atas batas dari user tanpa izin <code>cash.approve</code> menunggu di sini dan <strong>belum memengaruhi kas laci maupun rekening</strong>. Shift tidak bisa ditutup selama masih ada yang menunggu.</p>
          <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Waktu</th><th>Jenis</th><th>Keterangan</th><th>Pemohon</th><th className="text-right">Nominal</th><th>Status</th><th /></tr></thead>
            <tbody>{(reqs ?? []).map((r) => (
              <tr key={r.id} className="border-b border-slate-100">
                <td className="p-3">{new Date(r.requestedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' })}</td>
                <td>{r.kind === 'OUT' ? (OKIND[r.entryKind] ?? r.entryKind) : (MKIND[r.entryKind] ?? r.entryKind)}</td><td>{r.description}</td><td>{r.requestedByName}</td>
                <td className="text-right tabular-nums">{rp(r.amount)}</td>
                <td>{r.status === 'PENDING_APPROVAL' ? 'Menunggu' : r.status === 'APPROVED' ? `Disetujui${r.decidedByName ? ` (${r.decidedByName})` : ''}` : `Ditolak: ${r.rejectReason ?? ''}`}</td>
                <td className="p-2 text-right whitespace-nowrap">{r.status === 'PENDING_APPROVAL' && can('cash.approve') && <>
                  <button className="btn btn-primary mr-1" onClick={async () => { if (await act(() => api.post(`/cash/approvals/${r.id}/approve`), 'Permintaan disetujui')) { void reloadR(); void reloadO(); void reloadM(); void reloadE(); } }}>Setujui</button>
                  <button className="btn btn-ghost" onClick={async () => { const reason = prompt('Alasan menolak?'); if (reason && reason.trim().length >= 3 && await act(() => api.post(`/cash/approvals/${r.id}/reject`, { reason: reason.trim() }), 'Permintaan ditolak')) void reloadR(); }}>Tolak</button></>}</td>
              </tr>))}</tbody></table></div>
        </section>
      )}
    </div>
  );
}

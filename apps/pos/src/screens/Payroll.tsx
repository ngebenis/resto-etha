import { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal, TextPrompt } from '../lib/ui';

interface Employee { id: string; fullName: string; position: string | null; dailyWage: number; weekendBonus: number; isActive: boolean }
interface Att { id: string; employeeId: string; employeeName: string; date: string; wage: number; weekendBonus: number; dailyBonus: number; dailyBonusNote: string | null; status: string; payoutId: string | null; total: number }
interface Extra { id: string; employeeName: string; date: string; description: string; amount: number; status: string; payoutId: string | null }
interface Due { upTo: string; total: number; rows: { employeeId: string; fullName: string; days: number; wage: number; weekend: number; dailyBonus: number; extra: number; total: number }[] }
interface Payout { id: string; employeeName: string; paidDate: string; upTo: string; amount: number; source: string; status: string; voidReason: string | null; paidByName: string }

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
const isWeekend = (d: string) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
const money = (s: string) => Number(s.replace(/\D/g, ''));
const input = 'rounded-lg border border-slate-300 p-2';

export function PayrollModal({ onClose }: { onClose: () => void }) {
  const { can } = useApp();
  const [tab, setTab] = useState<'att' | 'extra' | 'pay' | 'emp'>('att');
  const tabs = [['att', 'Absensi'], ['extra', 'Bonus ekstra'], ['pay', 'Bayar upah'], ['emp', 'Karyawan']] as const;
  return (
    <Modal title="Karyawan & Gaji" onClose={onClose} wide>
      <div className="mb-3 flex flex-wrap gap-2" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`btn !min-h-10 text-sm ${tab === k ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
        Upah <strong>harian</strong> per hari hadir. <strong>Tidak ada uang lembur.</strong> Bonus akhir pekan otomatis untuk hari Sabtu/Minggu sebesar nilai bonus karyawan itu. Bonus harian dan bonus pekerjaan ekstra dicatat manual. Nominal diisi manajer per karyawan (belum ada nilai bawaan).
      </p>
      {tab === 'emp' && <Employees canManage={can('hr.manage')} />}
      {tab === 'att' && <Attendance canManage={can('hr.manage')} />}
      {tab === 'extra' && <Extras canManage={can('hr.manage')} />}
      {tab === 'pay' && <Pay canPay={can('payroll.pay')} />}
    </Modal>
  );
}

function useLoad<T>(path: string) {
  const { fail, tick } = useApp();
  const [data, setData] = useState<T | null>(null);
  const load = useCallback(async () => { try { setData(await api.get<T>(path)); } catch (e) { fail(e); } }, [path, fail]);
  useEffect(() => { void load(); }, [load, tick]);
  return [data, load] as const;
}
function useAct(load: () => Promise<void>) {
  const { fail, notify } = useApp();
  return async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); await load(); return true; } catch (e) { fail(e); return false; } };
}

function Employees({ canManage }: { canManage: boolean }) {
  const [list, load] = useLoad<Employee[]>('/employees?all=true');
  const act = useAct(load);
  const [f, setF] = useState({ name: '', position: '', wage: '', weekend: '' });
  const [edit, setEdit] = useState<Employee | null>(null);
  return (
    <div>
      <ul className="divide-y divide-slate-100">
        {list?.length === 0 && <li className="p-3 text-slate-500">Belum ada karyawan.</li>}
        {list?.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="mr-auto">
              <div className="font-semibold">{e.fullName}{e.position && <span className="ml-2 text-sm font-normal text-slate-600">{e.position}</span>}{!e.isActive && <span className="ml-2 text-xs text-slate-500">(nonaktif)</span>}</div>
              <div className="text-sm text-slate-600">Upah {formatRupiah(e.dailyWage)}/hari · bonus Sabtu/Minggu {formatRupiah(e.weekendBonus)}/hari</div>
            </div>
            {canManage && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setEdit(e)}>Ubah</button>}
            {canManage && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => act(() => api.patch(`/employees/${e.id}`, { isActive: !e.isActive }), e.isActive ? 'Karyawan dinonaktifkan' : 'Karyawan diaktifkan')}>{e.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>}
          </li>
        ))}
      </ul>
      {canManage && (
        <fieldset className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-5">
          <legend className="px-1 text-sm font-semibold">Tambah karyawan</legend>
          <input aria-label="Nama karyawan" className={input} placeholder="Nama" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input aria-label="Jabatan" className={input} placeholder="Jabatan (opsional)" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value })} />
          <input aria-label="Upah harian" className={input} placeholder="Upah harian (Rp)" inputMode="numeric" value={f.wage} onChange={(e) => setF({ ...f, wage: e.target.value })} />
          <input aria-label="Bonus Sabtu/Minggu" className={input} placeholder="Bonus Sabtu/Minggu (Rp)" inputMode="numeric" value={f.weekend} onChange={(e) => setF({ ...f, weekend: e.target.value })} />
          <button className="btn btn-primary" disabled={f.name.trim().length < 2 || !f.wage} onClick={async () => { if (await act(() => api.post('/employees', { fullName: f.name.trim(), ...(f.position.trim() ? { position: f.position.trim() } : {}), dailyWage: money(f.wage), weekendBonus: money(f.weekend) }), 'Karyawan ditambahkan')) setF({ name: '', position: '', wage: '', weekend: '' }); }}>Tambah</button>
        </fieldset>
      )}
      {edit && <EditEmployee e={edit} onClose={() => setEdit(null)} onSave={(b) => act(() => api.patch(`/employees/${edit.id}`, b), 'Karyawan diperbarui').then((ok) => ok && setEdit(null))} />}
    </div>
  );
}
function EditEmployee({ e, onClose, onSave }: { e: Employee; onClose: () => void; onSave: (b: object) => Promise<unknown> }) {
  const [wage, setWage] = useState(String(e.dailyWage)); const [wk, setWk] = useState(String(e.weekendBonus)); const [pos, setPos] = useState(e.position ?? '');
  return (
    <Modal title={`Ubah ${e.fullName}`} onClose={onClose}>
      <p className="mb-2 text-sm text-slate-600">Perubahan hanya berlaku untuk hari yang dicatat setelahnya; hari yang sudah tercatat tidak berubah.</p>
      <label className="block text-sm">Jabatan<input className={`${input} mb-2 w-full`} value={pos} onChange={(x) => setPos(x.target.value)} /></label>
      <label className="block text-sm">Upah harian (Rp)<input className={`${input} mb-2 w-full`} inputMode="numeric" value={wage} onChange={(x) => setWage(x.target.value)} /></label>
      <label className="block text-sm">Bonus Sabtu/Minggu (Rp)<input className={`${input} mb-3 w-full`} inputMode="numeric" value={wk} onChange={(x) => setWk(x.target.value)} /></label>
      <button className="btn btn-primary w-full" onClick={() => onSave({ position: pos.trim(), dailyWage: money(wage), weekendBonus: money(wk) })}>Simpan</button>
    </Modal>
  );
}

function Attendance({ canManage }: { canManage: boolean }) {
  const [date, setDate] = useState(today());
  const [emps] = useLoad<Employee[]>('/employees');
  const [list, load] = useLoad<Att[]>(`/attendance?from=${date}&to=${date}`);
  const act = useAct(load);
  const [bonus, setBonus] = useState<Record<string, { amount: string; note: string }>>({});
  const [cancel, setCancel] = useState<string | null>(null);
  const present = new Map((list ?? []).filter((a) => a.status === 'ACTIVE').map((a) => [a.employeeId, a]));
  return (
    <div>
      <div className="mb-3 flex items-center gap-2 text-sm"><label htmlFor="att-date">Tanggal</label>
        <input id="att-date" type="date" className={input} max={today()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        {isWeekend(date) && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-900">Akhir pekan — bonus Sabtu/Minggu berlaku</span>}</div>
      {emps?.length === 0 && <p className="p-3 text-slate-500">Tambahkan karyawan di tab Karyawan terlebih dahulu.</p>}
      <ul className="divide-y divide-slate-100">
        {emps?.map((e) => {
          const a = present.get(e.id); const b = bonus[e.id] ?? { amount: '', note: '' };
          return (
            <li key={e.id} className="flex flex-wrap items-center gap-2 py-2">
              <div className="mr-auto"><div className="font-semibold">{e.fullName}</div>
                {a && <div className="text-sm text-emerald-800">Hadir · {formatRupiah(a.total)}{a.weekendBonus > 0 && ` (termasuk bonus akhir pekan ${formatRupiah(a.weekendBonus)})`}{a.dailyBonus > 0 && ` · bonus ${formatRupiah(a.dailyBonus)}: ${a.dailyBonusNote}`}{a.payoutId && ' · sudah dibayar'}</div>}
              </div>
              {canManage && !a && <>
                <input aria-label={`Bonus harian ${e.fullName}`} className={`${input} w-36`} placeholder="Bonus harian" inputMode="numeric" value={b.amount} onChange={(x) => setBonus({ ...bonus, [e.id]: { ...b, amount: x.target.value } })} />
                {money(b.amount) > 0 && <input aria-label={`Catatan bonus ${e.fullName}`} className={`${input} w-44`} placeholder="Catatan bonus" value={b.note} onChange={(x) => setBonus({ ...bonus, [e.id]: { ...b, note: x.target.value } })} />}
                <button className="btn btn-primary !min-h-9 !px-3 text-sm" disabled={money(b.amount) > 0 && b.note.trim().length < 3}
                  onClick={() => act(() => api.post('/attendance', { id: uuid(), employeeId: e.id, date, ...(money(b.amount) > 0 ? { dailyBonus: money(b.amount), dailyBonusNote: b.note.trim() } : {}) }), `${e.fullName} dicatat hadir`)}>Hadir</button>
              </>}
              {canManage && a && !a.payoutId && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setCancel(a.id)}>Batalkan</button>}
            </li>
          );
        })}
      </ul>
      {cancel && <TextPrompt title="Batalkan absensi" label="Alasan" confirmText="Batalkan" onClose={() => setCancel(null)} onSubmit={async (reason) => { if (await act(() => api.post(`/attendance/${cancel}/cancel`, { reason }), 'Absensi dibatalkan')) setCancel(null); }} />}
    </div>
  );
}

function Extras({ canManage }: { canManage: boolean }) {
  const [emps] = useLoad<Employee[]>('/employees');
  const [from] = useState(() => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 30); return d.toISOString().slice(0, 10); });
  const [list, load] = useLoad<Extra[]>(`/extra-bonuses?from=${from}`);
  const act = useAct(load);
  const [f, setF] = useState({ employeeId: '', description: '', amount: '', date: '' });
  const [cancel, setCancel] = useState<string | null>(null);
  return (
    <div>
      {canManage && (
        <fieldset className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-5">
          <legend className="px-1 text-sm font-semibold">Catat bonus pekerjaan ekstra</legend>
          <select aria-label="Karyawan" className={input} value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Pilih karyawan…</option>{emps?.map((e) => <option key={e.id} value={e.id}>{e.fullName}</option>)}</select>
          <input aria-label="Pekerjaan" className={input} placeholder="Pekerjaan (min. 3 huruf)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
          <input aria-label="Nominal bonus" className={input} placeholder="Nominal (Rp)" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          <input aria-label="Tanggal kerja" type="date" className={input} max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          <button className="btn btn-primary" disabled={!f.employeeId || f.description.trim().length < 3 || money(f.amount) < 1}
            onClick={async () => { if (await act(() => api.post('/extra-bonuses', { id: uuid(), employeeId: f.employeeId, description: f.description.trim(), amount: money(f.amount), ...(f.date ? { date: f.date } : {}) }), 'Bonus dicatat')) setF({ ...f, description: '', amount: '' }); }}>Simpan</button>
        </fieldset>
      )}
      <ul className="divide-y divide-slate-100">
        {list?.length === 0 && <li className="p-3 text-slate-500">Belum ada bonus pekerjaan ekstra (30 hari terakhir).</li>}
        {list?.map((x) => (
          <li key={x.id} className={`flex flex-wrap items-center gap-2 py-2 ${x.status === 'CANCELLED' ? 'text-slate-400 line-through' : ''}`}>
            <div className="mr-auto"><div className="font-semibold">{x.employeeName} — {x.description}</div><div className="text-sm text-slate-600">{x.date}{x.payoutId && ' · sudah dibayar'}{x.status === 'CANCELLED' && ' · dibatalkan'}</div></div>
            <strong className="tabular-nums">{formatRupiah(x.amount)}</strong>
            {canManage && x.status === 'ACTIVE' && !x.payoutId && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setCancel(x.id)}>Batalkan</button>}
          </li>
        ))}
      </ul>
      {cancel && <TextPrompt title="Batalkan bonus" label="Alasan" confirmText="Batalkan" onClose={() => setCancel(null)} onSubmit={async (reason) => { if (await act(() => api.post(`/extra-bonuses/${cancel}/cancel`, { reason }), 'Bonus dibatalkan')) setCancel(null); }} />}
    </div>
  );
}

function Pay({ canPay }: { canPay: boolean }) {
  const [due, loadDue] = useLoad<Due>('/payroll/due');
  const [paid, loadPaid] = useLoad<Payout[]>('/payroll/payouts');
  const reload = async () => { await Promise.all([loadDue(), loadPaid()]); };
  const act = useAct(reload);
  const [source, setSource] = useState<'CASH_DRAWER' | 'OTHER'>('OTHER');
  const [voidId, setVoidId] = useState<string | null>(null);
  return (
    <div>
      <h3 className="mb-1 font-semibold">Belum dibayar (sampai hari ini)</h3>
      <div className="mb-2 flex items-center gap-2 text-sm"><label htmlFor="pay-src">Dibayar dari</label>
        <select id="pay-src" className={input} value={source} onChange={(e) => setSource(e.target.value as 'CASH_DRAWER' | 'OTHER')}><option value="OTHER">Sumber lain (bukan laci)</option><option value="CASH_DRAWER">Kas laci shift saya</option></select></div>
      <ul className="divide-y divide-slate-100">
        {due?.rows.length === 0 && <li className="p-3 text-slate-500">Tidak ada upah yang belum dibayar.</li>}
        {due?.rows.map((r) => (
          <li key={r.employeeId} className="flex flex-wrap items-center gap-2 py-2">
            <div className="mr-auto"><div className="font-semibold">{r.fullName}</div>
              <div className="text-sm text-slate-600">{r.days} hari · upah {formatRupiah(r.wage)} · akhir pekan {formatRupiah(r.weekend)} · bonus harian {formatRupiah(r.dailyBonus)} · ekstra {formatRupiah(r.extra)}</div></div>
            <strong className="tabular-nums">{formatRupiah(r.total)}</strong>
            {canPay && <button className="btn btn-primary !min-h-9 !px-3 text-sm" onClick={() => confirm(`Bayar ${r.fullName} ${formatRupiah(r.total)}?`) && act(() => api.post('/payroll/payouts', { id: uuid(), employeeId: r.employeeId, source }), `Pembayaran ${r.fullName} dicatat`)}>Bayar</button>}
          </li>
        ))}
      </ul>
      <h3 className="mb-1 mt-4 font-semibold">Riwayat pembayaran</h3>
      <ul className="divide-y divide-slate-100">
        {paid?.length === 0 && <li className="p-3 text-slate-500">Belum ada pembayaran.</li>}
        {paid?.map((p) => (
          <li key={p.id} className={`flex flex-wrap items-center gap-2 py-2 ${p.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
            <div className="mr-auto"><div className="font-semibold">{p.employeeName}</div><div className="text-sm text-slate-600">{p.paidDate} · sampai {p.upTo} · {p.source === 'CASH_DRAWER' ? 'kas laci' : 'sumber lain'} · oleh {p.paidByName}{p.voidReason && ` · batal: ${p.voidReason}`}</div></div>
            <strong className="tabular-nums">{formatRupiah(p.amount)}</strong>
            {canPay && p.status === 'PAID' && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setVoidId(p.id)}>Batalkan</button>}
          </li>
        ))}
      </ul>
      {voidId && <TextPrompt title="Batalkan pembayaran" label="Alasan" confirmText="Batalkan" onClose={() => setVoidId(null)} onSubmit={async (reason) => { if (await act(() => api.post(`/payroll/payouts/${voidId}/void`, { reason }), 'Pembayaran dibatalkan')) setVoidId(null); }} />}
    </div>
  );
}

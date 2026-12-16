import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { DateFormat, NumFormat, parseAmount, parseCsv, parseDate } from '../lib/csv';
import { rp, useAct } from '../lib/ui';

interface Account { id: string; name: string; isActive: boolean }
interface Row { date: string; direction: 'IN' | 'OUT'; amount: number; description: string; reference?: string }
interface Preview { index: number; kind: string; problem: string | null; duplicate: 'IMPORTED' | 'MANUAL' | null }
const IN_KINDS: Record<string, string> = { QRIS_SETTLEMENT: 'QRIS masuk', TRANSFER_IN: 'Transfer masuk', OTHER_IN: 'Masuk lainnya' };
const OUT_KINDS: Record<string, string> = { BANK_FEE: 'Biaya bank', TRANSFER_OUT: 'Transfer keluar', OTHER_OUT: 'Keluar lainnya', OWNER_WITHDRAWAL: 'Penarikan owner' };
const NONE = -1;

/** Impor mutasi dari berkas CSV (unduhan m-banking/internet banking). Format bank berbeda, jadi kolom dipetakan sendiri. */
export function BankImport({ accounts, onDone }: { accounts: Account[]; onDone: () => Promise<void> }) {
  const act = useAct(onDone);
  const [accountId, setAccountId] = useState('');
  const [grid, setGrid] = useState<string[][]>([]);
  const [header, setHeader] = useState(true);
  const [col, setCol] = useState({ date: NONE, desc: NONE, ref: NONE, amount: NONE, debit: NONE, credit: NONE });
  const [mode, setMode] = useState<'signed' | 'split'>('signed');
  const [df, setDf] = useState<DateFormat>('DMY');
  const [nf, setNf] = useState<NumFormat>('ID');
  const [pv, setPv] = useState<Preview[] | null>(null);
  const [kinds, setKinds] = useState<Record<number, string>>({});
  const [force, setForce] = useState<Record<number, boolean>>({});
  const [msg, setMsg] = useState('');

  const body = header ? grid.slice(1) : grid;
  const heads = grid[0] ?? [];
  const { rows, errors } = useMemo(() => {
    const out: Row[] = []; const err: string[] = [];
    body.forEach((r, i) => {
      const n = i + 1 + (header ? 1 : 0);
      const date = col.date >= 0 ? parseDate(r[col.date] ?? '', df) : null;
      if (!date) { err.push(`Baris ${n}: tanggal tidak terbaca`); return; }
      let signed: number | null = null;
      if (mode === 'signed') signed = col.amount >= 0 ? parseAmount(r[col.amount] ?? '', nf) : null;
      else {
        const dbt = col.debit >= 0 && (r[col.debit] ?? '').trim() ? parseAmount(r[col.debit], nf) : 0;
        const crd = col.credit >= 0 && (r[col.credit] ?? '').trim() ? parseAmount(r[col.credit], nf) : 0;
        signed = dbt === null || crd === null ? null : Math.abs(crd) - Math.abs(dbt);
      }
      if (signed === null) { err.push(`Baris ${n}: nominal tidak terbaca atau berpecahan`); return; }
      if (signed === 0) return;
      out.push({ date, direction: signed > 0 ? 'IN' : 'OUT', amount: Math.abs(signed), description: (col.desc >= 0 ? r[col.desc] : '')?.trim() || '(tanpa keterangan)', ...(col.ref >= 0 && r[col.ref]?.trim() ? { reference: r[col.ref].trim() } : {}) });
    });
    return { rows: out, errors: err };
  }, [body, col, df, nf, mode, header]);

  const send = (path: 'import/preview' | 'import') => api.post<{ rows: Preview[]; inserted: number; skippedImported: number; skippedManual: number }>(`/bank/accounts/${accountId}/${path}`,
    { rows: rows.map((r, i) => ({ ...r, ...(kinds[i] ? { kind: kinds[i] } : {}), ...(force[i] ? { force: true } : {}) })) });

  const sel = (label: string, key: keyof typeof col) => (
    <label className="text-sm">{label}<select aria-label={`Kolom ${label}`} className="inp block" value={col[key]} onChange={(e) => { setCol({ ...col, [key]: Number(e.target.value) }); setPv(null); }}>
      <option value={NONE}>— pilih —</option>{heads.map((h, i) => <option key={i} value={i}>{header ? `${i + 1}. ${h}` : `Kolom ${i + 1}`}</option>)}</select></label>
  );
  const ready = accountId && rows.length > 0 && col.date >= 0 && col.desc >= 0 && (mode === 'signed' ? col.amount >= 0 : col.debit >= 0 || col.credit >= 0);

  return (
    <section className="card space-y-3 p-3">
      <h3 className="text-lg font-semibold">Impor mutasi bank (CSV)</h3>
      <p className="text-sm text-slate-600">Unduh mutasi dari internet/m-banking dalam CSV, pilih rekening, lalu petakan kolomnya. Baris yang sudah pernah diimpor otomatis dilewati, dan baris yang sama dengan catatan manual (tanggal, arah, dan nominal sama; mis. tarik ATM) dilewati kecuali Anda centang "paksa".</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Rekening<select aria-label="Rekening impor" className="inp block" value={accountId} onChange={(e) => { setAccountId(e.target.value); setPv(null); }}><option value="">— pilih —</option>{accounts.filter((a) => a.isActive).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-sm">Berkas CSV<input aria-label="Berkas CSV mutasi" type="file" accept=".csv,text/csv,text/plain" className="block" onChange={async (e) => { const input = e.target; const f = input.files?.[0]; if (!f) return; const text = await f.text(); input.value = ''; setGrid(parseCsv(text)); setPv(null); setKinds({}); setForce({}); setMsg(''); }} /></label>
      </div>
      {grid.length > 0 && <>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={header} onChange={(e) => { setHeader(e.target.checked); setPv(null); }} /> Baris pertama judul kolom</label>
          {sel('Tanggal', 'date')}{sel('Keterangan', 'desc')}{sel('Referensi (opsional)', 'ref')}
          <label className="text-sm">Jenis kolom nominal<select aria-label="Mode nominal" className="inp block" value={mode} onChange={(e) => { setMode(e.target.value as 'signed' | 'split'); setPv(null); }}><option value="signed">Satu kolom (+ masuk / − keluar, atau akhiran CR/DB)</option><option value="split">Dua kolom: debit dan kredit</option></select></label>
          {mode === 'signed' ? sel('Nominal', 'amount') : <>{sel('Debit (keluar)', 'debit')}{sel('Kredit (masuk)', 'credit')}</>}
          <label className="text-sm">Format tanggal<select aria-label="Format tanggal" className="inp block" value={df} onChange={(e) => { setDf(e.target.value as DateFormat); setPv(null); }}><option value="DMY">31/12/2025 (hari/bulan/tahun)</option><option value="YMD">2025-12-31 (tahun-bulan-hari)</option></select></label>
          <label className="text-sm">Format angka<select aria-label="Format angka" className="inp block" value={nf} onChange={(e) => { setNf(e.target.value as NumFormat); setPv(null); }}><option value="ID">1.234.567,00 (Indonesia)</option><option value="EN">1,234,567.00</option></select></label>
        </div>
        <p className="text-sm text-slate-600">{rows.length} baris terbaca{errors.length ? `, ${errors.length} baris bermasalah` : ''}. {errors.slice(0, 3).join('; ')}</p>
        <button className="btn btn-ghost" disabled={!ready || errors.length > 0} onClick={async () => { try { setPv((await send('import/preview')).rows); } catch (e) { setMsg(String((e as Error).message)); } }}>Periksa (pratinjau)</button>
        {msg && <p className="text-sm text-red-700">{msg}</p>}
      </>}
      {pv && (
        <div className="space-y-2">
          <div className="max-h-80 overflow-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-2">Tanggal</th><th>Keterangan</th><th>Masuk/Keluar</th><th>Nominal</th><th>Jenis</th><th>Status</th></tr></thead>
            <tbody>{rows.map((r, i) => { const p = pv[i]; const kinds_ = r.direction === 'IN' ? IN_KINDS : OUT_KINDS; return (
              <tr key={i} className={`border-b ${p.duplicate && !force[i] ? 'text-slate-400' : ''}`}>
                <td className="p-2">{r.date}</td><td>{r.description}</td><td>{r.direction === 'IN' ? 'Masuk' : 'Keluar'}</td><td>{rp(r.amount)}</td>
                <td><select aria-label={`Jenis baris ${i + 1}`} className="inp" value={kinds[i] ?? p.kind} onChange={(e) => setKinds({ ...kinds, [i]: e.target.value })}>{Object.entries(kinds_).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                <td>{p.problem ? <span className="text-red-700">{p.problem}</span> : p.duplicate === 'IMPORTED' ? 'Sudah pernah diimpor (dilewati)' : p.duplicate === 'MANUAL' ? <label className="flex items-center gap-1">Sudah dicatat manual (dilewati) <input type="checkbox" aria-label={`Paksa baris ${i + 1}`} checked={!!force[i]} onChange={(e) => setForce({ ...force, [i]: e.target.checked })} /> paksa</label> : 'Baru'}</td>
              </tr>); })}</tbody></table></div>
          <button className="btn btn-primary" disabled={pv.some((p) => p.problem)} onClick={async () => { const ok = await act(async () => { const r = await send('import'); setMsg(`${r.inserted} baris diimpor, ${r.skippedImported} sudah pernah diimpor, ${r.skippedManual} sama dengan catatan manual.`); }, 'Mutasi diimpor'); if (ok) { setPv(null); setGrid([]); setKinds({}); setForce({}); } }}>Impor {pv.filter((p, i) => !p.problem && (!p.duplicate || force[i])).length} baris baru</button>
        </div>
      )}
      {msg && !pv && <p className="text-sm text-emerald-800">{msg}</p>}
    </section>
  );
}

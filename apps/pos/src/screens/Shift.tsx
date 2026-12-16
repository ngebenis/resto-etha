import { useEffect, useState } from 'react';
import type { CashSession } from '@resto/api-client';
import { formatRupiah } from '@resto/shared';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';

export function useShift() {
  const tick = useApp((s) => s.tick);
  const [shift, setShift] = useState<CashSession | null | undefined>(undefined);
  const reload = () => api.get<CashSession | null>('/cash-sessions/current').then(setShift).catch(() => undefined);
  useEffect(() => { void reload(); }, [tick]);
  return { shift, setShift, reload };
}

export function MoneyInput({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm text-slate-600">{label}</span>
      <input inputMode="numeric" className="w-full rounded-xl border border-slate-300 p-3 text-right text-2xl font-semibold" value={value ? value.toLocaleString('id-ID') : ''} placeholder="0"
        onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, '')) || 0)} />
    </label>
  );
}

export function ShiftModal({ shift, onClose, onChanged }: { shift: CashSession | null; onClose: () => void; onChanged: () => void }) {
  const { fail, notify } = useApp();
  const [amount, setAmount] = useState(0);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const diff = shift ? amount - shift.expectedCash : 0;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok); onChanged(); onClose(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  if (!shift) {
    return (
      <Modal title="Buka Shift Kasir" onClose={onClose}>
        <MoneyInput label="Saldo kas awal (uang di laci)" value={amount} onChange={setAmount} />
        <button className="btn btn-primary mt-4 w-full" disabled={busy} onClick={() => run(() => api.post('/cash-sessions/open', { openingCash: amount }), 'Shift dibuka')}>Buka shift</button>
      </Modal>
    );
  }
  return (
    <Modal title="Tutup Shift Kasir" onClose={onClose}>
      <dl className="mb-4 space-y-1 text-lg">
        <div className="flex justify-between"><dt>Saldo awal</dt><dd>{formatRupiah(shift.openingCash)}</dd></div>
        <div className="flex justify-between"><dt>Penjualan tunai</dt><dd>{formatRupiah(shift.cashSales)}</dd></div>
        {shift.cashIn > 0 && <div className="flex justify-between"><dt>Uang masuk laci (ATM/modal)</dt><dd>+{formatRupiah(shift.cashIn)}</dd></div>}
        {shift.cashPayroll > 0 && <div className="flex justify-between"><dt>Upah harian dari laci</dt><dd>-{formatRupiah(shift.cashPayroll)}</dd></div>}
        {shift.cashConsignment > 0 && <div className="flex justify-between"><dt>Bayar titipan (mis. krupuk)</dt><dd>-{formatRupiah(shift.cashConsignment)}</dd></div>}
        {shift.cashOut > 0 && <div className="flex justify-between"><dt>Setor ke bank / penarikan owner</dt><dd>-{formatRupiah(shift.cashOut)}</dd></div>}
        {shift.cashExpenses > 0 && <div className="flex justify-between"><dt>Pengeluaran dari laci</dt><dd>-{formatRupiah(shift.cashExpenses)}</dd></div>}
        {shift.cashRefunds > 0 && <div className="flex justify-between"><dt>Refund tunai</dt><dd>-{formatRupiah(shift.cashRefunds)}</dd></div>}
        <div className="flex justify-between font-bold"><dt>Seharusnya di laci</dt><dd>{formatRupiah(shift.expectedCash)}</dd></div>
      </dl>
      <MoneyInput label="Uang fisik hasil hitung" value={amount} onChange={setAmount} />
      {amount > 0 && <p className={`mt-2 font-semibold ${diff === 0 ? 'text-emerald-700' : 'text-red-700'}`}>{diff === 0 ? '✓ Sesuai' : `Selisih ${formatRupiah(diff)}`}</p>}
      {diff !== 0 && amount > 0 && <input className="mt-2 w-full rounded-xl border border-slate-300 p-3" placeholder="Alasan selisih (wajib)" value={reason} onChange={(e) => setReason(e.target.value)} />}
      <button className="btn btn-danger mt-4 w-full" disabled={busy || amount <= 0 || (diff !== 0 && reason.trim().length < 3)}
        onClick={() => confirm('Tutup shift sekarang?') && run(() => api.post(`/cash-sessions/${shift.id}/close`, { countedCash: amount, reason: reason.trim() || undefined }), 'Shift ditutup')}>Tutup shift</button>
    </Modal>
  );
}

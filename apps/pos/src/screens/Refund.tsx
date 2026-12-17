import { useMemo, useState } from 'react';
import type { Order } from '@resto/api-client';
import { calculateRefundAmount, formatRupiah } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';

type Disp = 'RESTOCK' | 'READY_PORTION' | 'WASTE';
const DISP_LABEL: Record<Disp, string> = { RESTOCK: 'Kembalikan ke stok', READY_PORTION: 'Porsi siap saji (untuk pesanan berikutnya)', WASTE: 'Terbuang' };
/** Pilihan yang diizinkan menurut status dapur (aturan yang sama divalidasi server). Item yang sudah disajikan tidak dioper ke pelanggan lain. */
function dispOptions(k: string | null): Disp[] {
  if (k === null || k === 'NEW' || k === 'PREPARING') return ['RESTOCK', 'WASTE'];
  if (k === 'READY') return ['READY_PORTION', 'WASTE'];
  return ['WASTE'];
}

export function RefundModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const { fail, notify } = useApp();
  const items = order.items.filter((i) => i.status !== 'CANCELLED');
  const method = order.payments.find((p) => p.status === 'VERIFIED')?.method;
  const [qty, setQty] = useState<Record<string, number>>({});
  const [disp, setDisp] = useState<Record<string, Disp>>({});
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const refundId = useMemo(() => uuid(), []); // sama untuk setiap kirim ulang -> tidak dobel

  const picked = items.filter((i) => (qty[i.id] ?? 0) > 0);
  const linesValue = picked.reduce((s, i) => s + i.unitPrice * (qty[i.id] ?? 0), 0);
  const remainingAfter = items.reduce((s, i) => s + i.quantity - i.refundedQty - (qty[i.id] ?? 0), 0);
  const preview = picked.length ? calculateRefundAmount({ total: order.total, subtotal: order.subtotal, refundedSoFar: order.refundedAmount }, linesValue, remainingAfter === 0) : 0;
  const valid = picked.length > 0 && reason.trim().length >= 3 && (method !== 'QRIS_STATIC' || reference.trim().length >= 3);

  const submit = async () => {
    setBusy(true);
    try {
      await api.post(`/orders/${order.id}/refunds`, { id: refundId, items: picked.map((i) => ({ orderItemId: i.id, quantity: qty[i.id], ...(i.status === 'SENT' ? { disposition: disp[i.id] ?? dispOptions(i.kitchenStatus)[0] } : {}) })), reason: reason.trim(), reference: reference.trim() || undefined });
      notify(`Refund ${formatRupiah(preview)} tercatat`);
      onDone();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Modal title={`Refund / Koreksi — #${order.orderNo}`} onClose={onClose} wide>
      <p className="mb-3 rounded-xl bg-amber-50 p-3 text-amber-900">Order sudah lunas dan tidak diubah. Refund dicatat terpisah dengan alasan dan jejak audit. Metode pengembalian: <strong>{method === 'CASH' ? 'Tunai (dari laci kas shift Anda)' : 'QRIS — transfer manual di luar sistem'}</strong>.</p>
      <ul className="divide-y divide-slate-100">
        {items.map((i) => {
          const left = i.quantity - i.refundedQty;
          const q = qty[i.id] ?? 0;
          return (
            <li key={i.id} className="flex items-center gap-3 py-2">
              <div className="flex-1"><div className="font-semibold">{i.name}</div>
                <div className="text-sm text-slate-500">{i.quantity}× @ {formatRupiah(i.unitPrice)}{i.refundedQty > 0 && ` · sudah di-refund ${i.refundedQty}`}</div></div>
              {left > 0 ? (
                <div className="flex items-center gap-2">
                  <button className="btn btn-ghost !min-h-10 !px-4" disabled={q <= 0} onClick={() => setQty({ ...qty, [i.id]: q - 1 })}>−</button>
                  <span className="w-8 text-center text-lg font-semibold">{q}</span>
                  <button className="btn btn-ghost !min-h-10 !px-4" disabled={q >= left} onClick={() => setQty({ ...qty, [i.id]: q + 1 })}>+</button>
                </div>
              ) : <span className="text-slate-500">Sudah habis di-refund</span>}
              {q > 0 && i.status === 'SENT' && (
                <select aria-label={`Nasib bahan ${i.name}`} className="rounded-lg border border-slate-300 p-2 text-sm" value={disp[i.id] ?? dispOptions(i.kitchenStatus)[0]} onChange={(e) => setDisp({ ...disp, [i.id]: e.target.value as Disp })}>
                  {dispOptions(i.kitchenStatus).map((d) => <option key={d} value={d}>{DISP_LABEL[d]}</option>)}
                </select>)}
            </li>
          );
        })}
      </ul>
      <input className="mt-3 w-full rounded-xl border border-slate-300 p-3" placeholder="Alasan refund (wajib)" value={reason} onChange={(e) => setReason(e.target.value)} />
      {method === 'QRIS_STATIC' && <input className="mt-2 w-full rounded-xl border border-slate-300 p-3" placeholder="Referensi bukti transfer pengembalian (wajib)" value={reference} onChange={(e) => setReference(e.target.value)} />}
      <div className="mt-3 flex items-baseline justify-between rounded-xl bg-slate-100 p-3"><span>Nilai refund</span><span className="text-3xl font-bold">{formatRupiah(preview)}</span></div>
      <p className="mt-1 text-xs text-slate-500">Nilai final dihitung server (proporsional dari total akhir termasuk diskon/service/pajak).</p>
      <button className="btn btn-danger mt-3 w-full !min-h-14" disabled={!valid || busy} onClick={() => confirm(`Catat refund ${formatRupiah(preview)}?`) && submit()}>Proses refund</button>
    </Modal>
  );
}

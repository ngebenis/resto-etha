import { useEffect, useMemo, useState } from 'react';
import type { CashSession, Order } from '@resto/api-client';
import { formatRupiah, tableText } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';
import { MoneyInput } from './Shift';

export function PaymentModal({ order, onClose, onPaid }: { order: Order; onClose: () => void; onPaid: () => void }) {
  const { fail, notify, can } = useApp();
  const pending = order.payments.find((p) => p.status === 'PENDING_VERIFICATION');
  const [method, setMethod] = useState<'CASH' | 'QRIS_STATIC'>(pending ? 'QRIS_STATIC' : 'CASH');
  // ID dibuat sekali per percobaan: kirim ulang (mis. jaringan putus) tidak menggandakan pembayaran.
  const cashPaymentId = useMemo(() => uuid(), []);
  const qrisPaymentId = useMemo(() => pending?.id ?? uuid(), [pending?.id]);
  const [tendered, setTendered] = useState(0);
  const [busy, setBusy] = useState(false);
  const [shift, setShift] = useState<CashSession | null | undefined>(undefined);
  const [opening, setOpening] = useState(0);
  const [reference, setReference] = useState('');
  const [qrisCreated, setQrisCreated] = useState(!!pending);
  const [rejectReason, setRejectReason] = useState('');

  useEffect(() => { api.get<CashSession | null>('/cash-sessions/current').then(setShift).catch(() => setShift(null)); }, []);
  const total = order.total;
  const change = tendered - total;
  const quick = useMemo(() => [...new Set([total, ...[50000, 100000, 150000, 200000].filter((n) => n > total)])], [total]);

  const run = async (fn: () => Promise<unknown>, ok?: string, after?: () => void) => {
    setBusy(true);
    try { await fn(); if (ok) notify(ok); after?.(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Modal title={`Pembayaran — Meja ${tableText(order) ?? '-'}`} onClose={onClose} wide>
      <div className="mb-4 rounded-xl bg-slate-100 p-4">
        {order.charges.length > 0 && (
          <div className="mb-2 space-y-0.5 text-sm text-slate-600">
            <div className="flex justify-between"><span>Subtotal</span><span>{formatRupiah(order.subtotal)}</span></div>
            {order.discount > 0 && <div className="flex justify-between"><span>Diskon</span><span>-{formatRupiah(order.discount)}</span></div>}
            {order.charges.map((c) => <div key={c.code} className="flex justify-between"><span>{c.name} ({c.rateBps / 100}%)</span><span>{formatRupiah(c.amount)}</span></div>)}
          </div>
        )}
        <div className="flex items-baseline justify-between"><span className="text-lg">Total tagihan</span><span className="text-4xl font-bold">{formatRupiah(total)}</span></div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <button className={`btn ${method === 'CASH' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setMethod('CASH')} disabled={qrisCreated}>💵 Tunai</button>
        <button className={`btn ${method === 'QRIS_STATIC' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setMethod('QRIS_STATIC')}>▦ QRIS</button>
      </div>

      {method === 'CASH' && (
        <div className="space-y-3">
          {shift === null && can('cash_session.manage') && (
            <div className="rounded-xl border border-amber-400 bg-amber-50 p-3">
              <p className="mb-2 font-medium">Shift belum dibuka. Buka shift untuk menerima uang tunai.</p>
              <MoneyInput label="Saldo kas awal" value={opening} onChange={setOpening} />
              <button className="btn btn-primary mt-2 w-full" disabled={busy} onClick={() => run(async () => setShift(await api.post<CashSession>('/cash-sessions/open', { openingCash: opening })), 'Shift dibuka')}>Buka shift</button>
            </div>
          )}
          <MoneyInput label="Uang diterima" value={tendered} onChange={setTendered} />
          <div className="flex flex-wrap gap-2">
            {quick.map((n) => <button key={n} className="btn btn-ghost" onClick={() => setTendered(n)}>{n === total ? 'Uang pas' : formatRupiah(n)}</button>)}
          </div>
          <div className={`rounded-xl p-3 text-xl font-bold ${tendered >= total ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
            {tendered >= total ? `Kembalian ${formatRupiah(change)}` : tendered > 0 ? `Kurang ${formatRupiah(total - tendered)}` : 'Masukkan uang diterima'}
          </div>
          <button className="btn btn-ok w-full !min-h-14 text-lg" disabled={busy || tendered < total || !shift}
            onClick={() => run(() => api.post('/payments', { id: cashPaymentId, orderId: order.id, method: 'CASH', tenderedAmount: tendered }), `Lunas. Kembalian ${formatRupiah(change)}`, onPaid)}>
            Terima pembayaran tunai
          </button>
        </div>
      )}

      {method === 'QRIS_STATIC' && (
        <div className="space-y-3">
          <div className="rounded-xl border-2 border-dashed border-slate-300 p-4 text-center text-slate-600">
            <p className="font-semibold">Tampilkan QRIS statis restoran kepada pelanggan</p>
            <p className="text-sm">Nominal yang harus dibayar: <strong>{formatRupiah(total)}</strong></p>
          </div>
          <p className="rounded-xl bg-amber-50 p-3 text-amber-900">⚠ Menampilkan QR atau screenshot pelanggan <strong>bukan bukti lunas</strong>. Pastikan dana sudah masuk di aplikasi/mutasi merchant sebelum memverifikasi.</p>
          {!qrisCreated ? (
            <button className="btn btn-primary w-full" disabled={busy} onClick={() => run(() => api.post('/payments', { id: qrisPaymentId, orderId: order.id, method: 'QRIS_STATIC' }), 'Menunggu verifikasi pembayaran', () => setQrisCreated(true))}>
              Mulai verifikasi QRIS
            </button>
          ) : (
            <>
              <label className="block"><span className="mb-1 block text-sm text-slate-600">Nomor referensi transaksi dari merchant (wajib)</span>
                <input className="w-full rounded-xl border border-slate-300 p-3 text-lg" value={reference} onChange={(e) => setReference(e.target.value)} /></label>
              <button className="btn btn-ok w-full !min-h-14 text-lg" disabled={busy || reference.trim().length < 3}
                onClick={() => run(() => api.post(`/payments/${qrisPaymentId}/verify`, { reference: reference.trim() }), 'Pembayaran QRIS terverifikasi', onPaid)}>
                ✓ Dana sudah masuk — verifikasi
              </button>
              <div className="flex gap-2">
                <input className="flex-1 rounded-xl border border-slate-300 p-3" placeholder="Alasan jika ditolak" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
                <button className="btn btn-danger" disabled={busy || rejectReason.trim().length < 3}
                  onClick={() => run(() => api.post(`/payments/${qrisPaymentId}/reject`, { reason: rejectReason.trim() }), 'Pembayaran ditolak', onClose)}>Tolak</button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

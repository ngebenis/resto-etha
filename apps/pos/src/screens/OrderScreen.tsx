import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Catalog, DiningTable, Order, OrderItem } from '@resto/api-client';
import { formatRupiah } from '@resto/shared';
import { api, ApiError, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal, TextPrompt } from '../lib/ui';
import { PaymentModal } from './Payment';
import { RefundModal } from './Refund';

const KITCHEN: Record<string, string> = { NEW: 'Baru di dapur', PREPARING: 'Dimasak', READY: 'Siap saji', SERVED: 'Disajikan', CANCELLED: 'Dibatalkan' };

export function OrderScreen({ orderId, onBack }: { orderId: string; onBack: () => void }) {
  const { fail, notify, can, tick } = useApp();
  const [order, setOrder] = useState<Order | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [cat, setCat] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<null | 'pay' | 'move' | 'cancel' | 'refund' | { cancelItem: OrderItem } | { note: OrderItem }>(null);

  const load = useCallback(async () => {
    try { setOrder(await api.get<Order>(`/orders/${orderId}`)); } catch (e) { fail(e); }
  }, [orderId, fail]);
  useEffect(() => { void load(); }, [load, tick]);
  useEffect(() => {
    api.get<Catalog>('/menu/catalog').then((c) => { setCatalog(c); setCat(c.categories[0]?.id ?? null); }).catch(fail);
  }, [fail]);

  const act = async <T,>(fn: () => Promise<T>, ok?: string) => {
    setBusy(true);
    try { const r = await fn(); if (ok) notify(ok); await load(); return r; } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const products = useMemo(() => catalog?.products.filter((p) => p.categoryId === cat) ?? [], [catalog, cat]);
  if (!order) return <div className="p-6 text-slate-500">Memuat order…</div>;

  const editable = order.status === 'OPEN';
  const live = order.items.filter((i) => i.status !== 'CANCELLED');
  const drafts = live.filter((i) => i.status === 'DRAFT');

  const addProduct = (productId: string) => {
    const existing = order.items.find((i) => i.productId === productId && i.status === 'DRAFT' && !i.note);
    return act(() => existing
      ? api.patch(`/orders/${orderId}/items/${existing.id}`, { quantity: existing.quantity + 1 })
      : api.post(`/orders/${orderId}/items`, { items: [{ id: uuid(), productId, quantity: 1 }] }));
  };
  const changeQty = (i: OrderItem, d: number) => i.quantity + d < 1
    ? act(() => api.post(`/orders/${orderId}/items/${i.id}/cancel`, { reason: 'Dihapus sebelum dikirim' }))
    : act(() => api.patch(`/orders/${orderId}/items/${i.id}`, { quantity: i.quantity + d }));

  const checkoutAndPay = async () => { const o = await act(() => api.post<Order>(`/orders/${orderId}/checkout`)); if (o) setModal('pay'); };

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Menu */}
      <section className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        <div className="flex items-center gap-2">
          <button className="btn btn-ghost" onClick={onBack}>← Denah</button>
          <h2 className="text-xl font-bold">Meja {order.tableNumber ?? 'Takeaway'} <span className="text-base font-normal text-slate-500">#{order.orderNo}</span></h2>
          <StatusBadge status={order.status} />
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {catalog?.categories.map((c) => (
            <button key={c.id} className={`btn whitespace-nowrap ${cat === c.id ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
        </div>
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-3 overflow-y-auto lg:grid-cols-3">
          {!catalog && <p className="col-span-full text-slate-500">Memuat menu…</p>}
          {products.map((p) => (
            <button key={p.id} disabled={!editable || busy || !p.isAvailable} onClick={() => addProduct(p.id)}
              className="card flex min-h-24 flex-col items-start justify-between p-3 text-left transition active:scale-95 disabled:opacity-40">
              <span className="text-lg font-semibold leading-tight">{p.name}</span>
              <span className="text-sky-800">{formatRupiah(p.price)}{p.isSample && <em className="ml-1 text-xs text-amber-700">(contoh)</em>}</span>
              {!p.isAvailable && <span className="text-sm text-red-700">Habis</span>}
            </button>
          ))}
        </div>
      </section>

      {/* Keranjang */}
      <aside className="card m-3 flex max-h-[55vh] min-h-0 flex-col md:max-h-none md:w-96">
        <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto p-3">
          {live.length === 0 && <p className="p-4 text-center text-slate-500">Belum ada pesanan. Pilih menu.</p>}
          {live.map((i) => (
            <div key={i.id} className="py-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{i.name}</div>
                  {i.modifiers.map((m) => <div key={m.id} className="text-sm text-slate-500">+ {m.name}</div>)}
                  {i.note && <div className="text-sm italic text-slate-500">“{i.note}”</div>}
                  {i.refundedQty > 0 && <div className="text-xs font-medium text-red-700">↩ {i.refundedQty} di-refund</div>}
                  <div className="mt-0.5 text-xs">
                    {i.status === 'DRAFT' ? <span className="rounded bg-slate-200 px-1.5 py-0.5">Belum dikirim</span> : <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800">{KITCHEN[i.kitchenStatus ?? 'NEW']}</span>}
                  </div>
                </div>
                <div className="text-right">{formatRupiah(i.lineTotal)}</div>
              </div>
              {editable && (
                <div className="mt-1 flex items-center gap-2">
                  {i.status === 'DRAFT' ? (
                    <>
                      <button className="btn btn-ghost !min-h-10 !px-4" onClick={() => changeQty(i, -1)} aria-label="Kurangi">−</button>
                      <span className="w-8 text-center text-lg font-semibold">{i.quantity}</span>
                      <button className="btn btn-ghost !min-h-10 !px-4" onClick={() => changeQty(i, +1)} aria-label="Tambah">+</button>
                      <button className="btn btn-ghost !min-h-10 !px-3 text-sm" onClick={() => setModal({ note: i })}>Catatan</button>
                    </>
                  ) : (
                    <>
                      <span className="text-lg font-semibold">×{i.quantity}</span>
                      <button className="btn btn-ghost !min-h-10 ml-auto !px-3 text-sm text-red-700" disabled={!can('order.cancel_item')} title={can('order.cancel_item') ? '' : 'Butuh izin supervisor'} onClick={() => setModal({ cancelItem: i })}>Batalkan…</button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
          {order.items.filter((i) => i.status === 'CANCELLED').length > 0 && (
            <details className="py-2 text-sm text-slate-500"><summary>{order.items.filter((i) => i.status === 'CANCELLED').length} item dibatalkan</summary>
              {order.items.filter((i) => i.status === 'CANCELLED').map((i) => <div key={i.id}>✕ {i.quantity}× {i.name} — {i.cancelReason}</div>)}</details>
          )}
        </div>

        <div className="space-y-2 border-t border-slate-200 p-3">
          {(order.discount > 0 || order.charges.length > 0) && (
            <div className="text-sm text-slate-600">
              <Row l="Subtotal" v={order.subtotal} />
              {order.discount > 0 && <Row l="Diskon" v={-order.discount} />}
              {order.charges.map((c) => <Row key={c.code} l={`${c.name} (${c.rateBps / 100}%)`} v={c.amount} />)}
            </div>
          )}
          <div className="flex items-baseline justify-between"><span className="text-lg">Total</span><span className="text-3xl font-bold">{formatRupiah(order.total)}</span></div>
          {editable && (
            <>
              <button className="btn btn-primary w-full" disabled={busy || drafts.length === 0} onClick={() => act(() => api.post(`/orders/${orderId}/send`), 'Terkirim ke dapur')}>
                🍳 Kirim ke dapur{drafts.length > 0 && ` (${drafts.reduce((s, i) => s + i.quantity, 0)})`}
              </button>
              <button className="btn btn-ok w-full" disabled={busy || live.length === 0 || drafts.length > 0} onClick={checkoutAndPay}>
                Bayar{drafts.length > 0 && ' (kirim dulu ke dapur)'}
              </button>
              <div className="grid grid-cols-2 gap-2">
                {can('order.move_table') && <button className="btn btn-ghost" onClick={() => setModal('move')}>⇄ Pindah meja</button>}
                <button className="btn btn-ghost text-red-700" onClick={() => setModal('cancel')}>Batalkan order</button>
              </div>
            </>
          )}
          {order.status === 'WAITING_PAYMENT' && (
            <>
              <button className="btn btn-ok w-full !min-h-14" onClick={() => setModal('pay')}>Bayar {formatRupiah(order.total)}</button>
              <button className="btn btn-ghost w-full" disabled={busy} onClick={() => act(() => api.post(`/orders/${orderId}/reopen`), 'Pesanan dibuka kembali')}>Tambah pesanan (buka kembali)</button>
            </>
          )}
          {order.status === 'PAID' && (
            <>
              <p className="rounded-xl bg-emerald-50 p-3 text-center font-semibold text-emerald-800">✓ Lunas</p>
              {order.refundedAmount > 0 && (
                <div className="rounded-xl bg-red-50 p-3 text-sm text-red-900">
                  <div className="font-semibold">Total di-refund: {formatRupiah(order.refundedAmount)} · Bersih {formatRupiah(order.total - order.refundedAmount)}</div>
                  {order.refunds.map((r) => <div key={r.id}>↩ {formatRupiah(r.amount)} — {r.reason} ({r.byName})</div>)}
                </div>
              )}
              {can('order.refund') && order.refundedAmount < order.total && <button className="btn btn-danger w-full" onClick={() => setModal('refund')}>↩ Refund / koreksi</button>}
            </>
          )}
        </div>
      </aside>

      {modal === 'pay' && <PaymentModal order={order} onClose={() => { setModal(null); void load(); }} onPaid={() => { setModal(null); onBack(); }} />}
      {modal === 'refund' && <RefundModal order={order} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} />}
      {modal === 'move' && <MoveModal orderId={orderId} onClose={() => setModal(null)} onMoved={() => { setModal(null); void load(); }} />}
      {modal === 'cancel' && (
        <TextPrompt title="Batalkan seluruh order?" label="Alasan pembatalan" confirmText="Ya, batalkan order" onClose={() => setModal(null)}
          onSubmit={async (reason) => { try { await api.post(`/orders/${orderId}/cancel`, { reason }); notify('Order dibatalkan'); onBack(); } catch (e) { fail(e); } }} />
      )}
      {typeof modal === 'object' && modal && 'cancelItem' in modal && (
        <TextPrompt title={`Batalkan ${modal.cancelItem.name}?`} label="Alasan (dapur akan diberi tahu)" confirmText="Batalkan item" onClose={() => setModal(null)}
          onSubmit={async (reason) => { await act(() => api.post(`/orders/${orderId}/items/${(modal.cancelItem).id}/cancel`, { reason }), 'Item dibatalkan'); setModal(null); }} />
      )}
      {typeof modal === 'object' && modal && 'note' in modal && (
        <TextPrompt title={`Catatan: ${modal.note.name}`} label="Contoh: tanpa sambal" confirmText="Simpan catatan" minLength={1} initial={modal.note.note ?? ''} onClose={() => setModal(null)}
          onSubmit={async (note) => { await act(() => api.patch(`/orders/${orderId}/items/${(modal.note).id}`, { note })); setModal(null); }} />
      )}
    </div>
  );
}

const Row = ({ l, v }: { l: string; v: number }) => <div className="flex justify-between"><span>{l}</span><span>{formatRupiah(v)}</span></div>;

function StatusBadge({ status }: { status: Order['status'] }) {
  const map = { OPEN: ['Terbuka', 'bg-amber-100 text-amber-900'], WAITING_PAYMENT: ['Menunggu pembayaran', 'bg-sky-100 text-sky-900'], PAID: ['Lunas', 'bg-emerald-100 text-emerald-900'], CANCELLED: ['Dibatalkan', 'bg-slate-200'] } as const;
  const [l, c] = map[status];
  return <span className={`rounded-full px-3 py-1 text-sm font-medium ${c}`}>{l}</span>;
}

function MoveModal({ orderId, onClose, onMoved }: { orderId: string; onClose: () => void; onMoved: () => void }) {
  const { fail, notify } = useApp();
  const [tables, setTables] = useState<DiningTable[]>([]);
  useEffect(() => { api.get<DiningTable[]>('/tables').then(setTables).catch(fail); }, [fail]);
  return (
    <Modal title="Pindah ke meja kosong" onClose={onClose}>
      <div className="grid grid-cols-4 gap-2">
        {tables.filter((t) => t.status === 'EMPTY').map((t) => (
          <button key={t.id} className="btn btn-ghost !min-h-16 text-xl" onClick={async () => {
            try { await api.post(`/orders/${orderId}/move-table`, { toTableId: t.id }); notify(`Dipindah ke meja ${t.tableNumber}`); onMoved(); }
            catch (e) { fail(e instanceof ApiError ? e : e); }
          }}>{t.tableNumber}</button>
        ))}
      </div>
      {tables.every((t) => t.status !== 'EMPTY') && <p className="text-slate-500">Tidak ada meja kosong.</p>}
    </Modal>
  );
}

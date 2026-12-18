import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Catalog, DiningTable, Order, OrderItem } from '@resto/api-client';
import { formatRupiah, tableText } from '@resto/shared';
import { api, ApiError, uuid } from '../lib/api';
import * as data from '../offline/data';
import { useApp } from '../lib/store';
import { Modal, TextPrompt } from '../lib/ui';
import { PaymentModal } from './Payment';
import { JOB_STATUS, PrintJob } from './Printers';
import { RefundModal } from './Refund';

const KITCHEN: Record<string, string> = { NEW: 'Baru di dapur', PREPARING: 'Dimasak', READY: 'Siap saji', SERVED: 'Disajikan', CANCELLED: 'Dibatalkan' };

export function OrderScreen({ orderId, onBack, onSwitch }: { orderId: string; onBack: () => void; onSwitch?: (id: string) => void }) {
  const { fail, notify, can, tick } = useApp();
  const [order, setOrder] = useState<Order | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [cat, setCat] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [offlineView, setOfflineView] = useState(false);
  const [catStale, setCatStale] = useState(false);
  const [offers, setOffers] = useState<PortionOffer[] | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [modal, setModal] = useState<null | 'pay' | 'move' | 'split' | 'merge' | 'cancel' | 'refund' | 'reprint' | { cancelItem: OrderItem } | { note: OrderItem }>(null);

  const load = useCallback(async () => {
    try { const r = await data.loadOrder(orderId); setOrder(r.order); setOfflineView(r.offline); } catch (e) { fail(e); }
  }, [orderId, fail]);
  useEffect(() => { void load(); }, [load, tick]);
  useEffect(() => {
    data.loadCatalog().then(({ catalog: c, stale }) => { setCatalog(c); setCatStale(stale); setCat((cur) => cur ?? c.categories[0]?.id ?? null); }).catch(fail);
  }, [fail, tick]);
  const [siblings, setSiblings] = useState<ActiveOrder[]>([]);
  const tableNo = order?.tableNumber ?? null; const ver = order?.version;
  useEffect(() => {
    if (tableNo == null) { setSiblings([]); return; }
    api.get<ActiveOrder[]>('/orders').then((l) => setSiblings(l.filter((o) => o.tableNumber === tableNo && o.id !== orderId))).catch(() => setSiblings([]));
  }, [tableNo, orderId, ver, tick]);
  const offline = useApp((s) => s.conn) === 'offline' || data.isOffline();
  const needOnline = offline ? 'Butuh koneksi ke server' : '';

  const act = async <T,>(fn: () => Promise<T>, ok?: string) => {
    setBusy(true);
    try { const r = await fn(); if (ok) notify(ok); await load(); return r; } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const actOnline = <T,>(fn: () => Promise<T>, ok?: string) => act(async () => { await data.requireSynced(orderId); return fn(); }, ok);

  const products = useMemo(() => catalog?.products.filter((p) => p.categoryId === cat) ?? [], [catalog, cat]);
  if (!order) return <div className="p-6 text-slate-500">Memuat order…</div>;

  const editable = order.status === 'OPEN';
  const live = order.items.filter((i) => i.status !== 'CANCELLED');
  const drafts = live.filter((i) => i.status === 'DRAFT');

  const addProduct = (productId: string, modifierIds: string[] = []) => act(() => data.addProduct(order, productId, modifierIds));
  const tapProduct = (productId: string) => {
    if (data.groupsFor(catalog, productId).length) setPicking(productId);
    else void addProduct(productId);
  };
  const changeQty = (i: OrderItem, d: number) => act(() => data.setQty(order, i, i.quantity + d));

  const sendNow = (ids: string[]) => actOnline(() => api.post(`/orders/${orderId}/send`, ids.length ? { usePortionItemIds: ids } : {}), 'Terkirim ke dapur');
  const sendToKitchen = async () => {
    const o = await actOnline(() => api.get<PortionOffer[]>(`/orders/${orderId}/portion-offers`));
    if (o === undefined) return;
    if (o.length) setOffers(o); else await sendNow([]);
  };

  const checkoutAndPay = async () => { const o = await actOnline(() => api.post<Order>(`/orders/${orderId}/checkout`)); if (o) setModal('pay'); };

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Menu */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-3">
        <div className="flex items-center gap-2">
          <button className="btn btn-ghost" onClick={onBack}>← Denah</button>
          <h2 className="text-xl font-bold">Meja {tableText(order) ?? 'Takeaway'} <span className="text-base font-normal text-slate-500">#{order.orderNo}</span></h2>
          <StatusBadge status={order.status} />
        </div>
        {siblings.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-slate-600">Tagihan lain di meja ini:</span>
            {siblings.map((s) => <button key={s.id} className="btn btn-ghost !min-h-9 !px-3" onClick={() => onSwitch?.(s.id)}>#{s.orderNo} · {formatRupiah(s.total)}</button>)}</div>
        )}
        {(offline || catStale) && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Mode offline: order tersimpan di perangkat dan dikirim otomatis saat tersambung. Kirim ke dapur, pembayaran, pindah meja, dan pembatalan butuh koneksi.{catStale && ' Menu dari penyimpanan perangkat.'}</p>}
        {!offline && order.local && <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">Menyinkronkan perubahan ke server…</p>}
        <div className="flex gap-2 overflow-x-auto pb-1">
          {catalog?.categories.map((c) => (
            <button key={c.id} className={`btn whitespace-nowrap ${cat === c.id ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
        </div>
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-3 overflow-y-auto lg:grid-cols-3">
          {!catalog && <p className="col-span-full text-slate-500">Memuat menu…</p>}
          {products.map((p) => (
            <button key={p.id} disabled={!editable || busy || !p.isAvailable} onClick={() => tapProduct(p.id)}
              className="card flex min-h-24 flex-col items-start justify-between p-3 text-left transition active:scale-95 disabled:opacity-40">
              <span className="text-lg font-semibold leading-tight">{p.name}</span>
              <span className="text-sky-800">{formatRupiah(p.price)}{p.isSample && <em className="ml-1 text-xs text-amber-700">(contoh)</em>}</span>
              {!p.isAvailable && <span className="text-sm text-red-700">Habis</span>}
            </button>
          ))}
        </div>
      </section>

      {/* Keranjang */}
      <aside className="card m-3 flex max-h-[55vh] min-h-0 shrink-0 flex-col md:max-h-none md:w-96">
        <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto p-3">
          {live.length === 0 && <p className="p-4 text-center text-slate-500">Belum ada pesanan. Pilih menu.</p>}
          {live.map((i) => (
            <div key={i.id} className="py-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{i.name}</div>
                  {i.modifiers.map((m) => <div key={m.id} className="text-sm text-slate-500">+ {m.name}</div>)}
                  {i.priceFlag === 'OFFLINE_PRICE_DIFFERS' && <div className="text-xs font-medium text-amber-800">⚠ Harga berbeda saat offline (memakai harga yang dilihat kasir)</div>}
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
                      <button className="btn btn-ghost !min-h-10 ml-auto !px-3 text-sm text-red-700" disabled={!can('order.cancel_item') || offline} title={offline ? needOnline : can('order.cancel_item') ? '' : 'Butuh izin supervisor'} onClick={() => setModal({ cancelItem: i })}>Batalkan…</button>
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
          <div className="flex items-baseline justify-between"><span className="text-lg">Total{order.local && <em className="ml-1 text-sm text-amber-700">(estimasi)</em>}</span><span className="text-3xl font-bold">{formatRupiah(order.total)}</span></div>
          {editable && (
            <>
              <button className="btn btn-primary w-full" disabled={busy || drafts.length === 0 || offline} title={needOnline} onClick={() => void sendToKitchen()}>
                🍳 Kirim ke dapur{drafts.length > 0 && ` (${drafts.reduce((s, i) => s + i.quantity, 0)})`}
              </button>
              <button className="btn btn-ok w-full" disabled={busy || live.length === 0 || drafts.length > 0 || offline} title={needOnline} onClick={checkoutAndPay}>
                Bayar{drafts.length > 0 && ' (kirim dulu ke dapur)'}
              </button>
              <div className="grid grid-cols-2 gap-2">
                {can('order.move_table') && <button className="btn btn-ghost" disabled={offline} title={needOnline} onClick={() => setModal('move')}>⇄ Pindah meja</button>}
                {can('order.split_merge') && <button className="btn btn-ghost" disabled={offline || offlineView || !!order.local || live.length < 2} title={needOnline || (live.length < 2 ? 'Butuh minimal 2 item' : '')} onClick={() => setModal('split')}>✂ Pisah tagihan</button>}
                {can('order.split_merge') && <button className="btn btn-ghost" disabled={offline || offlineView || !!order.local} title={needOnline} onClick={() => setModal('merge')}>⊕ Gabung tagihan</button>}
                <button className="btn btn-ghost text-red-700" disabled={offline || offlineView} title={needOnline} onClick={() => setModal('cancel')}>Batalkan order</button>
              </div>
            </>
          )}
          {order.status === 'WAITING_PAYMENT' && (
            <>
              <button className="btn btn-ok w-full !min-h-14" onClick={() => setModal('pay')}>Bayar {formatRupiah(order.total)}</button>
              <button className="btn btn-ghost w-full" disabled={busy} onClick={() => actOnline(() => api.post(`/orders/${orderId}/reopen`), 'Pesanan dibuka kembali')}>Tambah pesanan (buka kembali)</button>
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
              <ReceiptPrint orderId={orderId} tick={tick} canReprint={can('print.reprint')} onReprint={() => setModal('reprint')} />
              {can('order.refund') && order.refundedAmount < order.total && <button className="btn btn-danger w-full" onClick={() => setModal('refund')}>↩ Refund / koreksi</button>}
            </>
          )}
        </div>
      </aside>

      {modal === 'pay' && <PaymentModal order={order} onClose={() => { setModal(null); void load(); }} onPaid={() => { setModal(null); onBack(); }} />}
      {modal === 'reprint' && (
        <TextPrompt title="Cetak ulang struk" label="Alasan (struk akan bertanda SALINAN dan dicatat di audit)" confirmText="Cetak ulang" onClose={() => setModal(null)}
          onSubmit={async (reason) => { try { await api.post('/print-jobs/receipt', { orderId, reason }); notify('Struk salinan dikirim ke printer'); setModal(null); } catch (e) { fail(e); } }} />
      )}
      {offers && <PortionOfferModal offers={offers} onClose={() => setOffers(null)} onSend={(ids) => { setOffers(null); void sendNow(ids); }} />}
      {picking && catalog && (
        <ModifierPicker product={catalog.products.find((p) => p.id === picking)!} groups={data.groupsFor(catalog, picking)}
          onClose={() => setPicking(null)} onConfirm={(ids) => { const id = picking; setPicking(null); void addProduct(id, ids); }} />
      )}
      {modal === 'refund' && <RefundModal order={order} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} />}
      {modal === 'split' && <SplitModal order={order} onClose={() => setModal(null)} onDone={(n) => { setModal(null); notify(`Tagihan baru #${n} dibuat di meja yang sama`); void load(); }} />}
      {modal === 'merge' && <MergeModal order={order} onClose={() => setModal(null)} onDone={() => { setModal(null); notify('Tagihan digabung'); void load(); }} />}
      {modal === 'move' && <MoveModal orderId={orderId} onClose={() => setModal(null)} onMoved={() => { setModal(null); void load(); }} />}
      {modal === 'cancel' && (
        <TextPrompt title="Batalkan seluruh order?" label="Alasan pembatalan" confirmText="Ya, batalkan order" onClose={() => setModal(null)}
          onSubmit={async (reason) => { try { await data.requireSynced(orderId); await api.post(`/orders/${orderId}/cancel`, { reason }); notify('Order dibatalkan'); onBack(); } catch (e) { fail(e); } }} />
      )}
      {typeof modal === 'object' && modal && 'cancelItem' in modal && (
        <TextPrompt title={`Batalkan ${modal.cancelItem.name}?`} label="Alasan (dapur akan diberi tahu)" confirmText="Batalkan item" onClose={() => setModal(null)}
          onSubmit={async (reason) => { await actOnline(() => api.post(`/orders/${orderId}/items/${(modal.cancelItem).id}/cancel`, { reason }), 'Item dibatalkan'); setModal(null); }} />
      )}
      {typeof modal === 'object' && modal && 'note' in modal && (
        <TextPrompt title={`Catatan: ${modal.note.name}`} label="Contoh: tanpa sambal" confirmText="Simpan catatan" minLength={1} initial={modal.note.note ?? ''} onClose={() => setModal(null)}
          onSubmit={async (note) => { await act(() => data.setNote(order, modal.note, note)); setModal(null); }} />
      )}
    </div>
  );
}

const Row = ({ l, v }: { l: string; v: number }) => <div className="flex justify-between"><span>{l}</span><span>{formatRupiah(v)}</span></div>;

function StatusBadge({ status }: { status: Order['status'] }) {
  const map = { OPEN: ['Terbuka', 'bg-amber-100 text-amber-900'], WAITING_PAYMENT: ['Menunggu pembayaran', 'bg-sky-100 text-sky-900'], PAID: ['Lunas', 'bg-emerald-100 text-emerald-900'], CANCELLED: ['Dibatalkan', 'bg-slate-200'], MERGED: ['Digabung', 'bg-slate-200'] } as const;
  const [l, c] = map[status];
  return <span className={`rounded-full px-3 py-1 text-sm font-medium ${c}`}>{l}</span>;
}

interface ActiveOrder { id: string; orderNo: string; tableNumber: number | null; tableLabel?: string | null; status: string; total: number }

function SplitModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: (orderNo: string) => void }) {
  const fail = useApp((s) => s.fail);
  const live = order.items.filter((i) => i.status !== 'CANCELLED');
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const moved = live.filter((i) => pick.has(i.id)).reduce((s, i) => s + i.lineTotal, 0);
  const toggle = (id: string) => setPick((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const invalid = pick.size === 0 || pick.size >= live.length || order.discount > 0;
  return (
    <Modal title="Pisah tagihan per item" onClose={onClose}>
      <p className="mb-2 text-sm text-slate-600">Centang item yang pindah ke tagihan baru (meja sama). Satu baris pindah utuh dengan jumlahnya.</p>
      {order.discount > 0 && <p className="mb-2 rounded-lg bg-red-50 p-2 text-sm text-red-800">Order ini memiliki diskon; pisah tagihan belum diizinkan.</p>}
      <ul className="mb-3 divide-y divide-slate-100">
        {live.map((i) => (
          <li key={i.id}><label className="flex min-h-12 cursor-pointer items-center gap-3 py-2">
            <input type="checkbox" className="h-6 w-6" checked={pick.has(i.id)} onChange={() => toggle(i.id)} />
            <span className="flex-1">{i.quantity}× {i.name}</span><span>{formatRupiah(i.lineTotal)}</span></label></li>
        ))}
      </ul>
      <div className="mb-2 flex justify-between text-sm"><span>Pindah ke tagihan baru</span><strong>{formatRupiah(moved)}</strong></div>
      <div className="mb-3 flex justify-between text-sm"><span>Tetap di tagihan ini</span><strong>{formatRupiah(order.subtotal - moved)}</strong></div>
      {pick.size >= live.length && <p className="mb-2 text-sm text-amber-800">Sisakan minimal satu item di tagihan asal.</p>}
      <button className="btn btn-primary w-full" disabled={invalid || busy} onClick={async () => {
        setBusy(true);
        try { const r = await api.post<{ created: Order }>(`/orders/${order.id}/split`, { newOrderId: uuid(), itemIds: [...pick] }); onDone(r.created.orderNo); }
        catch (e) { fail(e); } finally { setBusy(false); }
      }}>Pisahkan</button>
    </Modal>
  );
}

function MergeModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const fail = useApp((s) => s.fail);
  const [list, setList] = useState<ActiveOrder[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<ActiveOrder[]>('/orders').then((l) => setList(l.filter((o) => o.id !== order.id && o.status === 'OPEN'))).catch(fail); }, [order.id, fail]);
  return (
    <Modal title="Gabung tagihan" onClose={onClose}>
      <p className="mb-2 text-sm text-slate-600">Pilih tagihan terbuka yang digabungkan KE tagihan ini (#{order.orderNo}). Item pindah ke sini; tagihan yang dipilih ditutup sebagai “Digabung”.</p>
      {list?.length === 0 && <p className="text-slate-500">Tidak ada tagihan terbuka lain.</p>}
      <div className="space-y-2">
        {list?.map((o) => (
          <button key={o.id} disabled={busy} className="btn btn-ghost w-full justify-between" onClick={async () => {
            if (!confirm(`Gabungkan #${o.orderNo} (meja ${tableText(o) ?? 'takeaway'}, ${formatRupiah(o.total)}) ke #${order.orderNo}?`)) return;
            setBusy(true);
            try { await api.post(`/orders/${order.id}/merge`, { sourceOrderId: o.id }); onDone(); } catch (e) { fail(e); } finally { setBusy(false); }
          }}><span>Meja {tableText(o) ?? 'takeaway'} · #{o.orderNo}</span><strong>{formatRupiah(o.total)}</strong></button>
        ))}
      </div>
    </Modal>
  );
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
            try { await api.post(`/orders/${orderId}/move-table`, { toTableId: t.id }); notify(`Dipindah ke meja ${t.tableLabel}`); onMoved(); }
            catch (e) { fail(e instanceof ApiError ? e : e); }
          }}>{t.tableLabel}</button>
        ))}
      </div>
      {tables.every((t) => t.status !== 'EMPTY') && <p className="text-slate-500">Tidak ada meja kosong.</p>}
    </Modal>
  );
}

function ReceiptPrint({ orderId, tick, canReprint, onReprint }: { orderId: string; tick: number; canReprint: boolean; onReprint: () => void }) {
  const fail = useApp((s) => s.fail);
  const [jobs, setJobs] = useState<PrintJob[] | null>(null);
  const load = useCallback(() => { api.get<PrintJob[]>(`/print-jobs?orderId=${orderId}`).then(setJobs).catch(() => setJobs(null)); }, [orderId]);
  useEffect(() => { load(); }, [load, tick]);
  const last = jobs?.find((j) => j.kind === 'RECEIPT');
  return (
    <div className="space-y-2">
      {last ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded-full px-2 py-0.5 ${JOB_STATUS[last.status][1]}`}>Struk: {JOB_STATUS[last.status][0]}</span>
          {last.lastError && last.status !== 'SENT' && <span className="text-red-700">{last.lastError}</span>}
          {last.status === 'FAILED' && canReprint && <button className="btn btn-ghost !min-h-8 !px-3 text-sm" onClick={() => api.post(`/print-jobs/${last.id}/retry`).then(load).catch(fail)}>Coba lagi</button>}
        </p>
      ) : <p className="text-sm text-slate-500">Struk belum dicetak (belum ada printer struk aktif atau belum dikirim).</p>}
      {canReprint && <button className="btn btn-ghost w-full" onClick={onReprint}>🖨 Cetak ulang struk</button>}
    </div>
  );
}

function ModifierPicker({ product, groups, onClose, onConfirm }: {
  product: Catalog['products'][number]; groups: ReturnType<typeof data.groupsFor>; onClose: () => void; onConfirm: (ids: string[]) => void;
}) {
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const toggle = (g: (typeof groups)[number], id: string) => setSel((s) => {
    const cur = s[g.id] ?? [];
    if (cur.includes(id)) return { ...s, [g.id]: cur.filter((x) => x !== id) };
    if (g.maxSelect === 1) return { ...s, [g.id]: [id] };
    if (cur.length >= g.maxSelect) return s;
    return { ...s, [g.id]: [...cur, id] };
  });
  const ids = groups.flatMap((g) => sel[g.id] ?? []);
  const delta = groups.flatMap((g) => g.modifiers).filter((m) => ids.includes(m.id)).reduce((t, m) => t + m.priceDelta, 0);
  const ok = groups.every((g) => (sel[g.id]?.length ?? 0) >= g.minSelect);
  return (
    <Modal title={product.name} onClose={onClose}>
      <div className="space-y-4">
        {groups.map((g) => (
          <fieldset key={g.id}>
            <legend className="mb-1 font-semibold">{g.name} <span className="text-sm font-normal text-slate-500">{g.minSelect > 0 ? `wajib pilih ${g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`}` : `opsional, maks ${g.maxSelect}`}</span></legend>
            <div className="grid grid-cols-2 gap-2">
              {g.modifiers.map((m) => {
                const on = (sel[g.id] ?? []).includes(m.id);
                return (
                  <button key={m.id} type="button" role={g.maxSelect === 1 ? 'radio' : 'checkbox'} aria-checked={on} onClick={() => toggle(g, m.id)}
                    className={`btn !justify-between ${on ? 'btn-primary' : 'btn-ghost'}`}>
                    <span>{on ? '✓ ' : ''}{m.name}</span>{m.priceDelta !== 0 && <span className="text-sm">{m.priceDelta > 0 ? '+' : '−'}{formatRupiah(Math.abs(m.priceDelta))}</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
        <button className="btn btn-primary w-full" disabled={!ok} onClick={() => onConfirm(ids)}>
          {ok ? `Tambah · ${formatRupiah(product.price + delta)}` : 'Lengkapi pilihan wajib'}
        </button>
      </div>
    </Modal>
  );
}

interface PortionOffer { itemId: string; name: string; quantity: number; available: number; expiresAt: string }
function PortionOfferModal({ offers, onClose, onSend }: { offers: PortionOffer[]; onClose: () => void; onSend: (ids: string[]) => void }) {
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(offers.map((o) => [o.itemId, true])));
  const time = (v: string) => new Date(v).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
  return (
    <Modal title="Ada porsi siap saji" onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">Menu ini sudah matang karena pesanan sebelumnya dibatalkan. Memakainya tidak memotong stok lagi dan langsung berstatus siap di dapur. Periksa kondisi makanan sebelum disajikan.</p>
      <div className="space-y-2">
        {offers.map((o) => (
          <label key={o.itemId} className="flex min-h-12 items-center gap-3 rounded-xl border border-slate-200 p-3">
            <input type="checkbox" className="h-6 w-6" checked={on[o.itemId]} onChange={(e) => setOn({ ...on, [o.itemId]: e.target.checked })} />
            <span className="flex-1"><strong>{o.quantity}× {o.name}</strong><span className="block text-sm text-slate-600">Tersedia {o.available} porsi · pakai sebelum {time(o.expiresAt)}</span></span>
          </label>
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <button className="btn btn-ghost flex-1" onClick={onClose}>Batal</button>
        <button className="btn btn-primary flex-1" onClick={() => onSend(offers.filter((o) => on[o.itemId]).map((o) => o.itemId))}>Kirim ke dapur</button>
      </div>
    </Modal>
  );
}

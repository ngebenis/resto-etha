/** Lapisan data POS: online-first, tetapi tetap bekerja dari cache lokal + outbox saat server tidak terjangkau. */
import type { Catalog, DiningTable, Layout, Order, OrderItem, Product } from '@resto/api-client';
import { calculateTotals } from '@resto/shared';
import { api, ApiError, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { OutboxRow, getOrder, kvGet, kvSet, outboxAll, putOrder, saveMutation } from './idb';
import { Calc, newLocalOrder, withDraftCancelled, withItem, withItemUpdate } from './reducers';
import { enqueueRow, flush, refreshCounts, useSync } from './sync';

export const isOffline = () => useApp.getState().conn === 'offline' || (typeof navigator !== 'undefined' && navigator.onLine === false);
const isNet = (e: unknown) => e instanceof ApiError && e.isNetwork;
const NEED_SYNC = 'Menu belum tersimpan di perangkat. Sambungkan ke server sekali untuk mengunduh data.';

interface Cached<T> { data: T; at: number }

export async function loadCatalog(): Promise<{ catalog: Catalog; stale: boolean }> {
  if (!isOffline()) {
    try {
      const c = await api.get<Catalog>('/menu/catalog');
      await kvSet('catalog', { data: c, at: Date.now() } satisfies Cached<Catalog>);
      return { catalog: c, stale: false };
    } catch (e) { if (!isNet(e)) throw e; }
  }
  const cached = await kvGet<Cached<Catalog>>('catalog');
  if (!cached) throw new Error(NEED_SYNC);
  return { catalog: cached.data, stale: true };
}

/** Menempelkan order yang dibuat offline (belum tersinkron) ke denah, agar meja tampil terisi di perangkat ini. */
async function overlay(layout: Layout): Promise<Layout> {
  const opens = (await outboxAll()).filter((r) => r.operation_type === 'ORDER_OPEN' && r.sync_status === 'PENDING');
  if (!opens.length) return layout;
  const tables = layout.tables.map((t) => {
    const o = opens.find((r) => r.payload.tableId === t.id);
    return o && t.status === 'EMPTY' ? { ...t, status: 'OCCUPIED' as const, activeOrderId: o.order_id, activeOrderTotal: null } : t;
  });
  return { ...layout, tables };
}

export async function loadLayout(): Promise<{ layout: Layout; stale: boolean; at: number | null }> {
  if (!isOffline()) {
    try {
      const l = await api.get<Layout>('/tables/layout');
      await kvSet('layout', { data: l, at: Date.now() } satisfies Cached<Layout>);
      return { layout: await overlay(l), stale: false, at: Date.now() };
    } catch (e) { if (!isNet(e)) throw e; }
  }
  const cached = await kvGet<Cached<Layout>>('layout');
  if (!cached) throw new Error('Denah belum tersimpan di perangkat. Sambungkan ke server sekali untuk mengunduh data.');
  return { layout: await overlay(cached.data), stale: true, at: cached.at };
}

const hasOps = async (orderId: string) => (await outboxAll()).some((r) => r.order_id === orderId);
export const orderHasPending = hasOps;

export async function loadOrder(id: string): Promise<{ order: Order; offline: boolean }> {
  if (!(await hasOps(id)) && !isOffline()) {
    try {
      const o = await api.get<Order>(`/orders/${id}`);
      await putOrder({ ...o, local: false });
      return { order: o, offline: false };
    } catch (e) { if (!isNet(e)) throw e; }
  }
  const local = await getOrder(id);
  if (!local) throw new Error('Order ini belum tersimpan di perangkat. Sambungkan ke server untuk membukanya.');
  return { order: local, offline: true };
}

async function calc(): Promise<Calc> {
  const rules = (await kvGet<Cached<Catalog>>('catalog'))?.data.charges ?? [];
  return (sub, disc) => { const t = calculateTotals(sub, disc, rules); return { serviceAmount: t.serviceAmount, taxAmount: t.taxAmount, charges: t.charges, total: t.total }; };
}
async function product(id: string): Promise<Product> {
  const p = (await kvGet<Cached<Catalog>>('catalog'))?.data.products.find((x) => x.id === id);
  if (!p) throw new Error(NEED_SYNC);
  return p;
}

type OpDef = { type: OutboxRow['operation_type']; entityId: string; payload: Record<string, unknown> };

async function queue(order: Order, op: OpDef, next: Order): Promise<Order> {
  const me = useApp.getState().me;
  if (!me) throw new Error('Belum login');
  const row = await enqueueRow({ operation_type: op.type, entity_id: op.entityId, order_id: order.id, payload: op.payload }, me.id);
  await saveMutation(next, row);
  await refreshCounts();
  void flush();
  return next;
}

/** Coba jalur online langsung (galat bisnis langsung tampil ke kasir); bila jaringan putus/ada antrean, masuk outbox. */
async function mutate(order: Order, op: OpDef, onlineCall: () => Promise<Order>, reduce: (o: Order, c: Calc) => Order): Promise<Order> {
  if (!(await hasOps(order.id)) && !isOffline()) {
    try {
      const o = await onlineCall();
      await putOrder({ ...o, local: false });
      return o;
    } catch (e) { if (!isNet(e)) throw e; }
  }
  const cur = (await getOrder(order.id)) ?? order;
  return queue(cur, op, reduce(cur, await calc()));
}

/** Grup modifier yang berlaku untuk produk (dari katalog tersimpan). */
export function groupsFor(catalog: Catalog | null | undefined, productId: string) {
  return (catalog?.modifierGroups ?? []).filter((g) => g.productIds.includes(productId) && g.modifiers.length > 0);
}

const sameMods = (a: { id: string }[], ids: string[]) => a.length === ids.length && [...a.map((m) => m.id)].sort().join() === [...ids].sort().join();

export async function addProduct(order: Order, productId: string, modifierIds: string[] = []): Promise<Order> {
  const existing = order.items.find((i) => i.productId === productId && i.status === 'DRAFT' && !i.note && sameMods(i.modifiers, modifierIds));
  if (existing) return setQty(order, existing, existing.quantity + 1);
  const p = await product(productId);
  const { catalog } = await loadCatalog();
  const mods = groupsFor(catalog, productId).flatMap((g) => g.modifiers).filter((m) => modifierIds.includes(m.id))
    .map((m) => ({ id: m.id, name: m.name, priceDelta: m.priceDelta }));
  const itemId = uuid();
  const unitPrice = p.price + mods.reduce((s, m) => s + m.priceDelta, 0);
  const body = modifierIds.length ? { modifierIds } : {};
  return mutate(order,
    { type: 'ITEM_ADD', entityId: itemId, payload: { orderId: order.id, items: [{ id: itemId, productId, quantity: 1, seenPrice: p.price, ...body }] } },
    () => api.post<Order>(`/orders/${order.id}/items`, { items: [{ id: itemId, productId, quantity: 1, ...body }] }),
    (o, c) => withItem(o, { id: itemId, productId, name: p.name, unitPrice, quantity: 1, modifiers: mods }, c));
}

export function setQty(order: Order, item: OrderItem, quantity: number): Promise<Order> {
  if (quantity < 1) return cancelDraft(order, item);
  return mutate(order, { type: 'ITEM_UPDATE', entityId: item.id, payload: { orderId: order.id, itemId: item.id, quantity } },
    () => api.patch<Order>(`/orders/${order.id}/items/${item.id}`, { quantity }), (o, c) => withItemUpdate(o, item.id, { quantity }, c));
}
export function setNote(order: Order, item: OrderItem, note: string): Promise<Order> {
  return mutate(order, { type: 'ITEM_UPDATE', entityId: item.id, payload: { orderId: order.id, itemId: item.id, note } },
    () => api.patch<Order>(`/orders/${order.id}/items/${item.id}`, { note }), (o, c) => withItemUpdate(o, item.id, { note }, c));
}
export function cancelDraft(order: Order, item: OrderItem): Promise<Order> {
  return mutate(order, { type: 'ITEM_CANCEL_DRAFT', entityId: item.id, payload: { orderId: order.id, itemId: item.id } },
    () => api.post<Order>(`/orders/${order.id}/items/${item.id}/cancel`, { reason: 'Dihapus sebelum dikirim' }), (o, c) => withDraftCancelled(o, item.id, c));
}

/** Buka meja kosong. Mengembalikan id order (order lokal bila offline). */
export async function openTable(t: DiningTable): Promise<string> {
  if (t.activeOrderId) return t.activeOrderId;
  const id = uuid();
  if (!isOffline()) {
    try {
      const o = await api.post<Order>('/orders', { id, tableId: t.id });
      await putOrder({ ...o, local: false });
      return o.id;
    } catch (e) {
      if (!isNet(e)) throw e;
    }
  }
  const me = useApp.getState().me;
  if (!me) throw new Error('Belum login');
  const order = newLocalOrder(id, t.id, t.tableNumber, t.tableLabel);
  const row = await enqueueRow({ operation_type: 'ORDER_OPEN', entity_id: id, order_id: id, payload: { id, tableId: t.id } }, me.id);
  await saveMutation(order, row);
  await refreshCounts();
  void flush();
  return id;
}

/** Aksi yang butuh server (kirim dapur, checkout, bayar, pindah meja, batal): sinkronkan dulu, tolak bila offline. */
export async function requireSynced(orderId: string): Promise<void> {
  if (isOffline()) throw new Error('Aksi ini membutuhkan koneksi ke server. Perubahan Anda tersimpan di perangkat dan akan disinkronkan.');
  if (await hasOps(orderId)) {
    await flush();
    if (await hasOps(orderId)) throw new Error('Masih ada perubahan offline yang belum tersinkron untuk order ini. Buka status sinkronisasi (lencana di atas) untuk menyelesaikannya.');
  }
}

export { useSync };

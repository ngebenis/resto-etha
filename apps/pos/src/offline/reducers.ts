/**
 * Reducer murni untuk tampilan order lokal (offline). Tanpa dependensi browser agar bisa diuji dengan node:test.
 * Total hanyalah ESTIMASI; server menghitung ulang saat sinkronisasi/checkout.
 */
import type { Order, OrderItem } from '@resto/api-client';

export type Calc = (subtotal: number, discount: number) => { serviceAmount: number; taxAmount: number; charges: Order['charges']; total: number };

export function recalc(o: Order, calc: Calc): Order {
  const subtotal = o.items.filter((i) => i.status !== 'CANCELLED').reduce((s, i) => s + i.lineTotal, 0);
  const discount = Math.min(o.discount, subtotal);
  const t = calc(subtotal, discount);
  return { ...o, subtotal, discount, serviceAmount: t.serviceAmount, taxAmount: t.taxAmount, charges: t.charges, total: t.total, local: true };
}

export function newLocalOrder(id: string, tableId: string | null, tableNumber: number | null, tableLabel?: string | null): Order {
  return {
    id, orderNo: `LOKAL-${id.slice(0, 4).toUpperCase()}`, tableId, tableNumber, tableLabel: tableLabel ?? (tableNumber != null ? String(tableNumber) : null), status: 'OPEN', guestCount: null, note: null,
    subtotal: 0, discount: 0, serviceAmount: 0, taxAmount: 0, total: 0, charges: [], refundedAmount: 0, version: 0,
    items: [], payments: [], refunds: [], local: true,
  };
}

export interface NewItem { id: string; productId: string; name: string; unitPrice: number; quantity: number; note?: string | null; modifiers?: { id: string; name: string; priceDelta: number }[] }

export function withItem(o: Order, it: NewItem, calc: Calc): Order {
  if (o.status !== 'OPEN') throw new Error('Order tidak sedang terbuka');
  if (o.items.some((x) => x.id === it.id)) return o; // idempoten
  const item: OrderItem = {
    id: it.id, productId: it.productId, name: it.name, unitPrice: it.unitPrice, quantity: it.quantity, note: it.note ?? null,
    status: 'DRAFT', lineTotal: it.unitPrice * it.quantity, cancelReason: null, kitchenStatus: null, refundedQty: 0, priceFlag: null, modifiers: it.modifiers ?? [],
  };
  return recalc({ ...o, items: [...o.items, item] }, calc);
}

export function withItemUpdate(o: Order, itemId: string, patch: { quantity?: number; note?: string }, calc: Calc): Order {
  if (o.status !== 'OPEN') throw new Error('Order tidak sedang terbuka');
  const it = o.items.find((x) => x.id === itemId);
  if (!it) throw new Error('Item tidak ditemukan');
  if (it.status !== 'DRAFT') throw new Error('Item sudah dikirim ke dapur dan tidak bisa diubah');
  const quantity = patch.quantity ?? it.quantity;
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('Jumlah tidak valid');
  const items = o.items.map((x) => (x.id === itemId ? { ...x, quantity, note: patch.note ?? x.note, lineTotal: x.unitPrice * quantity } : x));
  return recalc({ ...o, items }, calc);
}

export function withDraftCancelled(o: Order, itemId: string, calc: Calc): Order {
  if (o.status !== 'OPEN') throw new Error('Order tidak sedang terbuka');
  const it = o.items.find((x) => x.id === itemId);
  if (!it) throw new Error('Item tidak ditemukan');
  if (it.status === 'CANCELLED') return o;
  if (it.status !== 'DRAFT') throw new Error('Item yang sudah dikirim ke dapur tidak bisa dibatalkan saat offline');
  const items = o.items.map((x) => (x.id === itemId ? { ...x, status: 'CANCELLED' as const, cancelReason: 'Dihapus sebelum dikirim (offline)' } : x));
  return recalc({ ...o, items }, calc);
}

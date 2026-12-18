import { PoolClient } from 'pg';
import { ChargeRule, calculateTotals } from '@resto/shared';
import { Queryable } from '../../db/db.service';

export async function loadChargeRules(q: Queryable, storeId: string): Promise<ChargeRule[]> {
  const rows = (await q.query(
    `SELECT code, name, kind, rate_bps AS "rateBps", basis, is_active AS "isActive" FROM charge_rules WHERE store_id=$1`, [storeId])).rows;
  return rows as ChargeRule[];
}

/** Status meja mengikuti SEMUA order aktif di meja itu (split bill: beberapa order per meja). Meja DISABLED tidak diubah. */
export async function syncTableStatus(c: PoolClient, tableId: string | null): Promise<string | null> {
  if (!tableId) return null;
  const r = (await c.query<{ s: string }>(
    `UPDATE dining_tables t SET status = CASE
         WHEN EXISTS (SELECT 1 FROM orders o WHERE o.table_id=t.id AND o.status='OPEN') THEN 'OCCUPIED'
         WHEN EXISTS (SELECT 1 FROM orders o WHERE o.table_id=t.id AND o.status='WAITING_PAYMENT') THEN 'WAITING_PAYMENT'
         ELSE 'EMPTY' END, updated_at = now()
      WHERE t.id=$1 AND t.status <> 'DISABLED' RETURNING t.status AS s`, [tableId])).rows[0];
  return r?.s ?? null;
}

/** Hitung ulang subtotal & charge (hanya untuk order OPEN / saat checkout). */
export async function recalcOrder(c: PoolClient, orderId: string, storeId: string) {
  const o = (await c.query<{ discount: number }>('SELECT discount FROM orders WHERE id=$1', [orderId])).rows[0];
  const sub = (await c.query<{ s: number }>(`SELECT COALESCE(SUM(line_total),0)::numeric AS s FROM order_items WHERE order_id=$1 AND status <> 'CANCELLED'`, [orderId])).rows[0].s;
  const discount = Math.min(o.discount, sub);
  const t = calculateTotals(sub, discount, await loadChargeRules(c, storeId));
  await c.query(
    `UPDATE orders SET subtotal=$2, discount=$3, service_amount=$4, tax_amount=$5, total=$6, charge_snapshot=$7, version = version + 1, updated_at = now() WHERE id=$1`,
    [orderId, t.subtotal, t.discount, t.serviceAmount, t.taxAmount, t.total, JSON.stringify(t.charges)]);
  return t;
}

export async function loadOrder(q: Queryable, storeId: string, orderId: string) {
  const o = (await q.query(
    `SELECT o.id, o.order_no AS "orderNo", o.table_id AS "tableId", t.table_number AS "tableNumber", t.table_label AS "tableLabel", o.status, o.guest_count AS "guestCount", o.note,
            o.subtotal, o.discount, o.service_amount AS "serviceAmount", o.tax_amount AS "taxAmount", o.total, o.charge_snapshot AS charges,
            o.refunded_amount AS "refundedAmount", o.version, o.created_at AS "createdAt", o.closed_at AS "closedAt"
       FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id WHERE o.id=$1 AND o.store_id=$2`, [orderId, storeId])).rows[0];
  if (!o) return null;
  const items = (await q.query(
    `SELECT i.id, i.product_id AS "productId", i.product_name AS name, i.unit_price AS "unitPrice", i.quantity, i.note, i.status,
            i.line_total AS "lineTotal", i.price_flag AS "priceFlag", i.cancel_reason AS "cancelReason", k.status AS "kitchenStatus",
            COALESCE((SELECT SUM(ri.quantity) FROM refund_items ri WHERE ri.order_item_id = i.id),0)::int AS "refundedQty",
            COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.name, 'priceDelta', m.price_delta) ORDER BY m.name)
                        FROM order_item_modifiers m WHERE m.order_item_id = i.id), '[]'::json) AS modifiers
       FROM order_items i LEFT JOIN kitchen_ticket_items k ON k.order_item_id = i.id
      WHERE i.order_id=$1 ORDER BY i.created_at, i.id`, [orderId])).rows;
  const payments = (await q.query(
    `SELECT id, method, status, amount, tendered_amount AS "tenderedAmount", change_amount AS "changeAmount", reference, created_at AS "createdAt"
       FROM payments WHERE order_id=$1 ORDER BY created_at`, [orderId])).rows;
  const refunds = (await q.query(
    `SELECT r.id, r.method, r.amount, r.reason, r.reference, r.created_at AS "createdAt", u.full_name AS "byName"
       FROM refunds r JOIN users u ON u.id = r.created_by WHERE r.order_id=$1 ORDER BY r.created_at`, [orderId])).rows;
  return { ...o, items, payments, refunds };
}

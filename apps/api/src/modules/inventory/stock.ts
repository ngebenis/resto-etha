import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { badRequest, conflict, notFound } from '../../common/errors';

export type MovementKind = 'OPENING' | 'RECEIPT' | 'ADJUSTMENT' | 'WASTE' | 'OPNAME' | 'SALE' | 'SALE_RETURN';

export interface MovementInput {
  id?: string;
  storeId: string;
  ingredientId: string;
  kind: MovementKind;
  delta: number;
  unitCost?: number | null;
  reason?: string | null;
  refType?: string;
  refId?: string;
  by: string;
  approvedBy?: string | null;
}

/**
 * Satu-satunya jalan mengubah stok. Dipanggil di dalam transaksi pemanggil:
 * kunci baris saldo, tolak saldo negatif, lalu tulis movement append-only dengan saldo sesudahnya.
 * Bila `id` sudah ada (kirim ulang), tidak ada perubahan dan `duplicate: true`.
 */
export async function applyMovement(c: PoolClient, m: MovementInput): Promise<{ id: string; balanceAfter: number; duplicate: boolean }> {
  const id = m.id ?? randomUUID();
  const dup = (await c.query<{ ingredient_id: string; balance_after: number }>('SELECT ingredient_id, balance_after FROM stock_movements WHERE id=$1', [id])).rows[0];
  if (dup) {
    if (dup.ingredient_id !== m.ingredientId) throw conflict('ID_CONFLICT', 'ID operasi stok sudah dipakai bahan lain');
    return { id, balanceAfter: dup.balance_after, duplicate: true };
  }
  const ing = (await c.query('SELECT 1 FROM ingredients WHERE id=$1 AND store_id=$2', [m.ingredientId, m.storeId])).rows[0];
  if (!ing) throw notFound('Bahan');
  await c.query('INSERT INTO inventory_balances(ingredient_id, store_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [m.ingredientId, m.storeId]);
  const upd = (await c.query<{ quantity: number }>(
    `UPDATE inventory_balances SET quantity = quantity + $2, updated_at = now() WHERE ingredient_id=$1 AND quantity + $2 >= 0 RETURNING quantity`,
    [m.ingredientId, m.delta])).rows[0];
  if (!upd) {
    const cur = (await c.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [m.ingredientId])).rows[0].quantity;
    throw conflict('INSUFFICIENT_STOCK', `Stok tidak cukup (tersedia ${cur}, perubahan ${m.delta})`);
  }
  await c.query(
    `INSERT INTO stock_movements(id, store_id, ingredient_id, kind, quantity_delta, balance_after, unit_cost, reason, ref_type, ref_id, created_by, approved_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, m.storeId, m.ingredientId, m.kind, m.delta, upd.quantity, m.unitCost ?? null, m.reason ?? null, m.refType ?? null, m.refId ?? null, m.by, m.approvedBy ?? null]);
  return { id, balanceAfter: upd.quantity, duplicate: false };
}

/** Konversi eksplisit ke satuan dasar. Satuan tanpa konversi terdaftar ditolak (tidak ditebak). */
export async function toBase(c: PoolClient, storeId: string, ingredientId: string, unitCode: string | undefined, qty: number): Promise<{ baseQty: number; factor: number; unit: string; baseUnit: string }> {
  const ing = (await c.query<{ base_unit: string; is_active: boolean }>('SELECT base_unit, is_active FROM ingredients WHERE id=$1 AND store_id=$2', [ingredientId, storeId])).rows[0];
  if (!ing) throw notFound('Bahan');
  const unit = unitCode ?? ing.base_unit;
  let factor = 1;
  if (unit !== ing.base_unit) {
    const f = (await c.query<{ f: number }>('SELECT factor_to_base AS f FROM ingredient_units WHERE ingredient_id=$1 AND unit_code=$2', [ingredientId, unit])).rows[0];
    if (!f) throw badRequest('UNIT_NOT_CONVERTIBLE', `Satuan ${unit} belum punya konversi ke ${ing.base_unit} untuk bahan ini`);
    factor = f.f;
  }
  const baseQty = (await c.query<{ q: number }>('SELECT round($1::numeric * $2::numeric, 3) AS q', [qty, factor])).rows[0].q;
  if (baseQty <= 0) throw badRequest('QUANTITY_TOO_SMALL', 'Jumlah terlalu kecil setelah dikonversi ke satuan dasar');
  return { baseQty, factor, unit, baseUnit: ing.base_unit };
}

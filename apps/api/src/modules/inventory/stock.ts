import { randomUUID } from 'node:crypto';
import { PoolClient, QueryResult, QueryResultRow } from 'pg';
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

export interface MovementResult { id: string; balanceAfter: number; duplicate: boolean; costValue: number; unknownQty: number }
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Satu-satunya jalan mengubah stok. Dipanggil di dalam transaksi pemanggil:
 * kunci baris saldo, tolak saldo negatif, lalu tulis movement append-only dengan saldo sesudahnya.
 * Bila `id` sudah ada (kirim ulang), tidak ada perubahan dan `duplicate: true`.
 *
 * Biaya (valuasi): stok masuk membuat lapisan harga (`unitCost` null = harga belum diisi, bukan nol) dan memperbarui
 * rata-rata bergerak dari stok yang harganya diketahui. Stok keluar menghabiskan lapisan terlama dulu; nilai yang dicatat
 * mengikuti metode toko (AVERAGE = jumlah berharga x rata-rata, FIFO = jumlah x harga lapisan). Bagian tanpa harga dicatat di
 * `unknownQty`, tidak dihitung nol. `costValue` selalu positif (nilai bagian yang harganya diketahui).
 */
export async function applyMovement(c: PoolClient, m: MovementInput): Promise<MovementResult> {
  const id = m.id ?? randomUUID();
  const dup = (await c.query<{ ingredient_id: string; balance_after: number; cost_value: number | null; cost_unknown_qty: number }>('SELECT ingredient_id, balance_after, cost_value, cost_unknown_qty FROM stock_movements WHERE id=$1', [id])).rows[0];
  if (dup) {
    if (dup.ingredient_id !== m.ingredientId) throw conflict('ID_CONFLICT', 'ID operasi stok sudah dipakai bahan lain');
    return { id, balanceAfter: dup.balance_after, duplicate: true, costValue: Number(dup.cost_value ?? 0), unknownQty: Number(dup.cost_unknown_qty) };
  }
  const ing = (await c.query('SELECT 1 FROM ingredients WHERE id=$1 AND store_id=$2', [m.ingredientId, m.storeId])).rows[0];
  if (!ing) throw notFound('Bahan');
  await c.query('INSERT INTO inventory_balances(ingredient_id, store_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [m.ingredientId, m.storeId]);
  const upd = (await c.query<{ quantity: number; avg_cost: number | null }>(
    `UPDATE inventory_balances SET quantity = quantity + $2, updated_at = now() WHERE ingredient_id=$1 AND quantity + $2 >= 0 RETURNING quantity, avg_cost`,
    [m.ingredientId, m.delta])).rows[0];
  if (!upd) {
    const cur = (await c.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [m.ingredientId])).rows[0].quantity;
    throw conflict('INSUFFICIENT_STOCK', `Stok tidak cukup (tersedia ${cur}, perubahan ${m.delta})`);
  }
  const method = (await c.query<{ m: 'AVERAGE' | 'FIFO' }>('SELECT costing_method AS m FROM stores WHERE id=$1', [m.storeId])).rows[0].m;
  let costValue = 0; let unknownQty = 0;
  const layerOps: { id: string; take: number }[] = [];
  const inboundCost = m.delta > 0 ? (m.unitCost ?? null) : null;

  if (m.delta > 0) {
    if (inboundCost === null) unknownQty = m.delta; else costValue = r4(m.delta * inboundCost);
  } else {
    const q = -m.delta;
    const layers = (await c.query<{ id: string; remaining: number; unit_cost: number | null }>(
      'SELECT id, remaining, unit_cost FROM stock_cost_layers WHERE ingredient_id=$1 AND remaining > 0 ORDER BY received_at, id FOR UPDATE', [m.ingredientId])).rows;
    let need = q; let knownTaken = 0; let fifoValue = 0;
    for (const l of layers) {
      if (need <= 0) break;
      const take = Math.min(need, Number(l.remaining));
      layerOps.push({ id: l.id, take });
      if (l.unit_cost === null) unknownQty += take; else { knownTaken += take; fifoValue += take * Number(l.unit_cost); }
      need = r3(need - take);
    }
    if (need > 0) unknownQty += need; // lapisan tidak menutup jumlah keluar (data lama): tidak ditebak, ditandai tanpa harga
    unknownQty = r3(unknownQty); knownTaken = r3(knownTaken);
    costValue = method === 'FIFO' ? r4(fifoValue) : r4(knownTaken * Number(upd.avg_cost ?? 0));
  }

  await c.query(
    `INSERT INTO stock_movements(id, store_id, ingredient_id, kind, quantity_delta, balance_after, unit_cost, reason, ref_type, ref_id, created_by, approved_by, cost_method, cost_value, cost_unknown_qty)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [id, m.storeId, m.ingredientId, m.kind, m.delta, upd.quantity, inboundCost, m.reason ?? null, m.refType ?? null, m.refId ?? null, m.by, m.approvedBy ?? null, method,
      m.delta > 0 && inboundCost === null ? null : costValue, unknownQty]);

  if (m.delta > 0) {
    if (inboundCost !== null) {
      const kq = Number((await c.query<{ kq: number }>(
        `SELECT COALESCE(sum(remaining),0) AS kq FROM stock_cost_layers WHERE ingredient_id=$1 AND remaining > 0 AND unit_cost IS NOT NULL`, [m.ingredientId])).rows[0].kq);
      await c.query(
        `UPDATE inventory_balances SET avg_cost = round((CASE WHEN $2::numeric > 0 THEN COALESCE(avg_cost,0) * $2::numeric ELSE 0 END + $3::numeric * $4::numeric) / ($2::numeric + $3::numeric), 4) WHERE ingredient_id=$1`,
        [m.ingredientId, kq, m.delta, inboundCost]);
    }
    await c.query('INSERT INTO stock_cost_layers(store_id, ingredient_id, movement_id, quantity, remaining, unit_cost) VALUES ($1,$2,$3,$4,$4,$5)', [m.storeId, m.ingredientId, id, m.delta, inboundCost]);
  } else {
    for (const op of layerOps) await c.query('UPDATE stock_cost_layers SET remaining = round(remaining - $2::numeric, 3) WHERE id=$1', [op.id, op.take]);
  }
  return { id, balanceAfter: upd.quantity, duplicate: false, costValue, unknownQty };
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

/**
 * Nilai stok saat ini. Rata-rata bergerak = stok berharga x rata-rata; FIFO = jumlah sisa lapisan x harga lapisan.
 * Stok tanpa harga TIDAK dihitung nol: dilaporkan terpisah (unknownQuantity) dan ditandai.
 */
export async function stockValuation(db: { query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>> }, storeId: string) {
  const method = (await db.query<{ m: 'AVERAGE' | 'FIFO' }>('SELECT costing_method AS m FROM stores WHERE id=$1', [storeId])).rows[0].m;
  const rows = (await db.query<{ ingredientId: string; name: string; baseUnit: string; quantity: number; avgCost: number | null; knownQuantity: number; unknownQuantity: number; fifoValue: number }>(
    `SELECT i.id AS "ingredientId", i.name, i.base_unit AS "baseUnit", COALESCE(b.quantity,0) AS quantity, b.avg_cost AS "avgCost",
            COALESCE(l.known,0) AS "knownQuantity", COALESCE(l.unknown,0) AS "unknownQuantity", COALESCE(l.fifo,0) AS "fifoValue"
       FROM ingredients i LEFT JOIN inventory_balances b ON b.ingredient_id=i.id
       LEFT JOIN LATERAL (SELECT sum(remaining) FILTER (WHERE unit_cost IS NOT NULL) AS known, sum(remaining) FILTER (WHERE unit_cost IS NULL) AS unknown,
                                 sum(remaining * unit_cost) AS fifo FROM stock_cost_layers WHERE ingredient_id=i.id AND remaining > 0) l ON true
      WHERE i.store_id=$1 AND i.is_active AND COALESCE(b.quantity,0) > 0 ORDER BY i.name`, [storeId])).rows;
  const out = rows.map((r) => {
    const averageValue = Math.round(Number(r.knownQuantity) * Number(r.avgCost ?? 0));
    const fifoValue = Math.round(Number(r.fifoValue));
    return { ...r, quantity: Number(r.quantity), knownQuantity: Number(r.knownQuantity), unknownQuantity: Number(r.unknownQuantity), averageValue, fifoValue, value: method === 'FIFO' ? fifoValue : averageValue, costMissing: Number(r.unknownQuantity) > 0 };
  });
  return {
    method, rows: out,
    totals: { value: out.reduce((s, x) => s + x.value, 0), averageValue: out.reduce((s, x) => s + x.averageValue, 0), fifoValue: out.reduce((s, x) => s + x.fifoValue, 0), ingredientsMissingCost: out.filter((x) => x.costMissing).length },
    note: 'Nilai hanya mencakup stok yang harganya sudah diketahui (penerimaan barang atau harga yang diisi saat opname/koreksi). Stok tanpa harga ditandai, tidak dihitung nol.',
  };
}

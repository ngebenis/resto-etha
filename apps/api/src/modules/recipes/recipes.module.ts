import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsPositive, IsString, IsUUID, Max, Min, ValidateNested } from 'class-validator';
import { PoolClient } from 'pg';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { applyMovement, toBase } from '../inventory/stock';

class RecipeLineDto {
  @IsUUID() ingredientId!: string;
  @IsOptional() @IsString() unitCode?: string;
  @IsPositive() quantity!: number;
}
class RecipeDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => RecipeLineDto) items!: RecipeLineDto[];
}
class ModStockLineDto {
  @IsUUID() ingredientId!: string;
  @IsIn(['ADD', 'SUBTRACT']) effect!: 'ADD' | 'SUBTRACT';
  @IsOptional() @IsString() unitCode?: string;
  @IsPositive() quantity!: number;
}
class ModStockDto {
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => ModStockLineDto) items!: ModStockLineDto[];
}
class ModStockEnabledDto { @IsBoolean() enabled!: boolean; }
class HoldDto {
  @IsInt() @Min(0) @Max(1440) readyPortionHoldMinutes!: number;
}

export interface Offer { itemId: string; name: string; quantity: number; available: number; expiresAt: string }
interface DraftItem { id: string; productId: string; name: string; quantity: number }

/**
 * Pemotongan stok dari resep (hanya resep CONFIRMED), pengembalian stok, dan porsi siap saji.
 * Semua method berjalan di dalam transaksi pemanggil (client `c`).
 */
interface ConsRow { ingredient_id: string; deducted: number; returned: number; cost_value: number; cost_unknown_qty: number; returned_cost_value: number; returned_unknown_qty: number }
const CONS_COLS = 'ingredient_id, deducted, returned, cost_value, cost_unknown_qty, returned_cost_value, returned_unknown_qty';
const q3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Bahan kembali ke stok dengan BIAYA YANG SAMA seperti saat dipotong (bukan harga hari ini), agar nilai stok dan HPP konsisten.
 * Bagian yang dulu tanpa harga kembali sebagai bagian tanpa harga.
 */
async function returnToStock(c: PoolClient, a: Actor, orderItemId: string, l: ConsRow, back: number, reason: string) {
  const deducted = Number(l.deducted);
  const knownTotal = q3(deducted - Number(l.cost_unknown_qty));
  const knownReturned = q3(Number(l.returned) - Number(l.returned_unknown_qty));
  const knownBack = knownTotal > 0 ? Math.max(0, Math.min(q3(back * knownTotal / deducted), q3(knownTotal - knownReturned))) : 0;
  const unknownBack = q3(back - knownBack);
  const unit = knownTotal > 0 ? Math.round((Number(l.cost_value) / knownTotal) * 10000) / 10000 : null;
  if (knownBack > 0) await applyMovement(c, { storeId: a.storeId, ingredientId: l.ingredient_id, kind: 'SALE_RETURN', delta: knownBack, unitCost: unit, reason, refType: 'order_item', refId: orderItemId, by: a.id });
  if (unknownBack > 0) await applyMovement(c, { storeId: a.storeId, ingredientId: l.ingredient_id, kind: 'SALE_RETURN', delta: unknownBack, unitCost: null, reason, refType: 'order_item', refId: orderItemId, by: a.id });
  await c.query(
    `UPDATE item_consumptions SET returned = returned + $3, returned_cost_value = returned_cost_value + $4, returned_unknown_qty = returned_unknown_qty + $5 WHERE order_item_id=$1 AND ingredient_id=$2`,
    [orderItemId, l.ingredient_id, back, Math.round(knownBack * (unit ?? 0) * 10000) / 10000, unknownBack]);
}

@Injectable()
export class RecipeStockService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async holdMinutes(c: PoolClient, storeId: string): Promise<number> {
    return (await c.query<{ m: number }>('SELECT ready_portion_hold_minutes AS m FROM stores WHERE id=$1', [storeId])).rows[0].m;
  }

  /** Porsi yang lewat batas waktu ditandai EXPIRED (tidak bisa dipakai lagi). Stok sudah terpotong saat dikirim, jadi tidak ada gerakan stok. */
  async sweepExpired(c: PoolClient, a: Actor) {
    const r = (await c.query<{ id: string; product_id: string; remaining: number }>(
      `UPDATE ready_portions SET status='EXPIRED' WHERE store_id=$1 AND status='HELD' AND expires_at <= now() RETURNING id, product_id, remaining`, [a.storeId])).rows;
    for (const p of r) await this.audit.log(a, a.storeId, 'recipe.portion_expired', 'ready_portion', p.id, { productId: p.product_id, remaining: p.remaining }, c);
  }

  async offers(c: PoolClient, a: Actor, orderId: string): Promise<Offer[]> {
    await this.sweepExpired(c, a);
    const drafts = (await c.query<{ id: string; product_id: string; name: string; quantity: number }>(
      `SELECT i.id, i.product_id, i.product_name AS name, i.quantity FROM order_items i JOIN orders o ON o.id=i.order_id
        WHERE i.order_id=$1 AND o.store_id=$2 AND i.status='DRAFT' ORDER BY i.created_at, i.id`, [orderId, a.storeId])).rows;
    const avail = new Map<string, { n: number; exp: string }>();
    for (const p of (await c.query<{ product_id: string; n: number; exp: string }>(
      `SELECT product_id, sum(remaining)::int AS n, min(expires_at)::text AS exp FROM ready_portions
        WHERE store_id=$1 AND status='HELD' AND remaining>0 AND expires_at > now() GROUP BY product_id`, [a.storeId])).rows) avail.set(p.product_id, { n: p.n, exp: p.exp });
    const out: Offer[] = [];
    for (const d of drafts) {
      const s = avail.get(d.product_id);
      if (s && s.n >= d.quantity) { out.push({ itemId: d.id, name: d.name, quantity: d.quantity, available: s.n, expiresAt: s.exp }); s.n -= d.quantity; }
    }
    return out;
  }

  /** Dipanggil setelah tiket dapur dibuat: pakai porsi siap saji yang dipilih, sisanya memotong stok sesuai resep CONFIRMED. */
  async afterSend(c: PoolClient, a: Actor, order: { id: string; orderNo: string }, drafts: DraftItem[], claimIds: string[]) {
    await this.sweepExpired(c, a);
    const claimSet = new Set(claimIds);
    for (const id of claimSet) if (!drafts.some((d) => d.id === id)) throw badRequest('PORTION_NOT_OFFERED', 'Item tidak ada di antara item yang akan dikirim');
    for (const d of drafts.filter((x) => claimSet.has(x.id))) await this.claim(c, a, order, d);
    for (const d of drafts.filter((x) => !claimSet.has(x.id))) await this.consume(c, a, order, d);
  }

  private async claim(c: PoolClient, a: Actor, order: { id: string; orderNo: string }, d: DraftItem) {
    const ps = (await c.query<{ id: string; remaining: number }>(
      `SELECT id, remaining FROM ready_portions WHERE store_id=$1 AND product_id=$2 AND status='HELD' AND remaining>0 AND expires_at > now() ORDER BY expires_at, id FOR UPDATE`,
      [a.storeId, d.productId])).rows;
    if (ps.reduce((s, p) => s + p.remaining, 0) < d.quantity) throw conflict('PORTION_UNAVAILABLE', `Porsi siap saji ${d.name} sudah tidak tersedia; kirim tanpa memakai porsi siap saji`);
    let need = d.quantity;
    for (const p of ps) {
      if (need <= 0) break;
      const take = Math.min(need, p.remaining);
      await c.query(`UPDATE ready_portions SET remaining = remaining - $2, status = CASE WHEN remaining - $2 = 0 THEN 'USED' ELSE status END WHERE id=$1`, [p.id, take]);
      await c.query('INSERT INTO portion_claims(portion_id, order_item_id, quantity, claimed_by) VALUES ($1,$2,$3,$4)', [p.id, d.id, take, a.id]);
      need -= take;
    }
    await c.query(`UPDATE kitchen_ticket_items SET status='READY', status_changed_by=$2, status_changed_at=now() WHERE order_item_id=$1`, [d.id, a.id]);
    await this.audit.log(a, a.storeId, 'recipe.portion_claimed', 'order_item', d.id, { orderId: order.id, orderNo: order.orderNo, product: d.name, quantity: d.quantity }, c);
  }

  private async consume(c: PoolClient, a: Actor, order: { id: string; orderNo: string }, d: DraftItem) {
    const base = (await c.query<{ ingredient_id: string; base_quantity: number }>(
      `SELECT ri.ingredient_id, ri.base_quantity FROM recipes r JOIN recipe_items ri ON ri.recipe_id=r.id WHERE r.product_id=$1 AND r.store_id=$2 AND r.status='CONFIRMED' ORDER BY ri.ingredient_id`,
      [d.productId, a.storeId])).rows;
    // Per 1 porsi: resep dasar + (hanya bila fitur diaktifkan owner dan resep dasar terkonfirmasi) efek modifier yang dipilih.
    const per = new Map<string, number>(base.map((l) => [l.ingredient_id, Number(l.base_quantity)]));
    if (base.length) {
      const enabled = (await c.query<{ e: boolean }>('SELECT modifier_stock_enabled AS e FROM stores WHERE id=$1', [a.storeId])).rows[0].e;
      if (enabled) {
        const mods = (await c.query<{ ingredient_id: string; effect: 'ADD' | 'SUBTRACT'; base_quantity: number }>(
          `SELECT ms.ingredient_id, ms.effect, ms.base_quantity FROM order_item_modifiers om JOIN modifier_stock_items ms ON ms.modifier_id=om.modifier_id WHERE om.order_item_id=$1`, [d.id])).rows;
        for (const m of mods) per.set(m.ingredient_id, (per.get(m.ingredient_id) ?? 0) + (m.effect === 'ADD' ? 1 : -1) * Number(m.base_quantity));
      }
    }
    const lines = [...per.entries()].filter(([, q]) => q > 0).sort(([x], [y]) => (x < y ? -1 : 1)).map(([ingredient_id, base_quantity]) => ({ ingredient_id, base_quantity }));
    for (const l of lines) {
      const required = Math.round(l.base_quantity * d.quantity * 1000) / 1000;
      await c.query('INSERT INTO inventory_balances(ingredient_id, store_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [l.ingredient_id, a.storeId]);
      const bal = (await c.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1 FOR UPDATE', [l.ingredient_id])).rows[0].quantity;
      const deducted = Math.min(bal, required);
      let costValue = 0; let unknownQty = 0;
      if (deducted > 0) {
        const mv = await applyMovement(c, { storeId: a.storeId, ingredientId: l.ingredient_id, kind: 'SALE', delta: -deducted, reason: `Penjualan order #${order.orderNo}`, refType: 'order_item', refId: d.id, by: a.id });
        costValue = mv.costValue; unknownQty = mv.unknownQty;
      }
      await c.query('INSERT INTO item_consumptions(order_item_id, ingredient_id, required, deducted, cost_value, cost_unknown_qty) VALUES ($1,$2,$3,$4,$5,$6)', [d.id, l.ingredient_id, required, deducted, costValue, unknownQty]);
      if (deducted < required) {
        await this.audit.log(a, a.storeId, 'recipe.stock_shortfall', 'order_item', d.id, { ingredientId: l.ingredient_id, required, deducted, product: d.name }, c);
      }
    }
  }

  /** Item yang sudah dikirim dibatalkan. `kitchenStatus` = status item di dapur saat pembatalan. */
  async releaseOnCancel(c: PoolClient, a: Actor, item: { id: string; productId: string; quantity: number; kitchenStatus: string | null; readyAt: string | null }) {
    const claims = (await c.query<{ id: string; portion_id: string; quantity: number }>(
      'SELECT id, portion_id, quantity FROM portion_claims WHERE order_item_id=$1 AND released_at IS NULL FOR UPDATE', [item.id])).rows;
    if (claims.length) {
      for (const cl of claims) {
        await c.query(`UPDATE ready_portions SET remaining = remaining + $2,
                         status = CASE WHEN status='EXPIRED' OR expires_at <= now() THEN 'EXPIRED' ELSE 'HELD' END WHERE id=$1`, [cl.portion_id, cl.quantity]);
        await c.query('UPDATE portion_claims SET released_at=now() WHERE id=$1', [cl.id]);
      }
      await this.audit.log(a, a.storeId, 'recipe.portion_returned', 'order_item', item.id, { quantity: item.quantity }, c);
      return;
    }
    const cons = (await c.query<ConsRow>(`SELECT ${CONS_COLS} FROM item_consumptions WHERE order_item_id=$1 FOR UPDATE`, [item.id])).rows;
    if (!cons.length) return;
    if (item.kitchenStatus === 'READY') {
      const hold = await this.holdMinutes(c, a.storeId);
      if (hold > 0) {
        const p = (await c.query<{ id: string }>(
          `INSERT INTO ready_portions(store_id, product_id, source_order_item_id, quantity, remaining, ready_at, expires_at, status)
           VALUES ($1,$2,$3,$4,$4,$5::timestamptz, $5::timestamptz + make_interval(mins => $6),
                   CASE WHEN $5::timestamptz + make_interval(mins => $6) > now() THEN 'HELD' ELSE 'EXPIRED' END) RETURNING id`,
          [a.storeId, item.productId, item.id, item.quantity, item.readyAt ?? new Date().toISOString(), hold])).rows[0];
        await this.audit.log(a, a.storeId, 'recipe.portion_created', 'ready_portion', p.id, { orderItemId: item.id, quantity: item.quantity, holdMinutes: hold }, c);
      } else {
        await this.audit.log(a, a.storeId, 'recipe.cooked_item_wasted', 'order_item', item.id, { quantity: item.quantity }, c);
      }
      return; // sudah matang: stok tidak dikembalikan
    }
    for (const l of cons) {
      const back = Math.round((l.deducted - l.returned) * 1000) / 1000;
      if (back <= 0) continue;
      await returnToStock(c, a, item.id, l, back, 'Item dibatalkan sebelum matang');
    }
    await this.audit.log(a, a.storeId, 'recipe.stock_returned', 'order_item', item.id, { quantity: item.quantity }, c);
  }

  /**
   * Item di-refund setelah bayar. `disposition` sudah divalidasi pemanggil terhadap status dapur.
   * RESTOCK: bahan kembali sebanding jumlah yang di-refund. READY_PORTION: porsi matang ditahan sesuai batas waktu.
   * WASTE: stok sudah terpotong saat dikirim ke dapur, jadi hanya dicatat (tidak ada gerakan baru agar tidak terpotong dua kali).
   */
  async applyRefundDisposition(c: PoolClient, a: Actor, it: { id: string; productId: string; itemQuantity: number; quantity: number; disposition: 'RESTOCK' | 'READY_PORTION' | 'WASTE'; readyAt: string | null }) {
    if (it.disposition === 'RESTOCK') {
      const cons = (await c.query<ConsRow>(`SELECT ${CONS_COLS} FROM item_consumptions WHERE order_item_id=$1 FOR UPDATE`, [it.id])).rows;
      for (const l of cons) {
        const share = Math.round((l.deducted * it.quantity / it.itemQuantity) * 1000) / 1000;
        const back = Math.min(share, Math.round((l.deducted - l.returned) * 1000) / 1000);
        if (back <= 0) continue;
        await returnToStock(c, a, it.id, l, back, 'Refund: item belum diolah, bahan kembali ke stok');
      }
      await this.audit.log(a, a.storeId, 'recipe.refund_restocked', 'order_item', it.id, { quantity: it.quantity }, c);
      return 'RESTOCK';
    }
    if (it.disposition === 'READY_PORTION') {
      const hold = await this.holdMinutes(c, a.storeId);
      const ex = (await c.query<{ id: string; status: string }>('SELECT id, status FROM ready_portions WHERE source_order_item_id=$1 FOR UPDATE', [it.id])).rows[0];
      if (hold > 0 && !ex) {
        const p = (await c.query<{ id: string }>(
          `INSERT INTO ready_portions(store_id, product_id, source_order_item_id, quantity, remaining, ready_at, expires_at, status)
           VALUES ($1,$2,$3,$4,$4,$5::timestamptz, $5::timestamptz + make_interval(mins => $6),
                   CASE WHEN $5::timestamptz + make_interval(mins => $6) > now() THEN 'HELD' ELSE 'EXPIRED' END) RETURNING id`,
          [a.storeId, it.productId, it.id, it.quantity, it.readyAt ?? new Date().toISOString(), hold])).rows[0];
        await this.audit.log(a, a.storeId, 'recipe.portion_created', 'ready_portion', p.id, { orderItemId: it.id, quantity: it.quantity, holdMinutes: hold, via: 'refund' }, c);
        return 'READY_PORTION';
      }
      // Batas waktu 0 atau porsi item ini sudah pernah dibuat: dicatat terbuang.
      await this.audit.log(a, a.storeId, 'recipe.cooked_item_wasted', 'order_item', it.id, { quantity: it.quantity, via: 'refund' }, c);
      return 'WASTE';
    }
    await this.audit.log(a, a.storeId, 'recipe.cooked_item_wasted', 'order_item', it.id, { quantity: it.quantity, via: 'refund' }, c);
    return 'WASTE';
  }
}

const RECIPE_SQL = `
  SELECT p.id AS "productId", p.name AS "productName", p.is_sample AS "isSample", COALESCE(r.status, 'NONE') AS status, r.confirmed_at AS "confirmedAt",
         COALESCE((SELECT json_agg(json_build_object('ingredientId', ri.ingredient_id, 'name', i.name, 'unitCode', ri.unit_code, 'quantity', ri.quantity,
                     'baseQuantity', ri.base_quantity, 'baseUnit', i.base_unit) ORDER BY i.name)
                     FROM recipe_items ri JOIN ingredients i ON i.id=ri.ingredient_id WHERE ri.recipe_id=r.id), '[]'::json) AS items
    FROM products p LEFT JOIN recipes r ON r.product_id=p.id
   WHERE p.store_id=$1 AND p.is_active`;

@ApiTags('recipes')
@Controller('recipes')
export class RecipesController {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly stock: RecipeStockService) {}

  @Get() @RequirePermissions('inventory.view')
  async list(@CurrentActor() a: Actor) { return (await this.db.query(`${RECIPE_SQL} ORDER BY p.name`, [a.storeId])).rows; }

  @Get('portions') @RequirePermissions('inventory.view')
  async portions(@CurrentActor() a: Actor) {
    return this.db.tx(async (c) => {
      await this.stock.sweepExpired(c, a);
      return (await c.query(
        `SELECT rp.id, p.name AS "productName", rp.quantity, rp.remaining, rp.ready_at AS "readyAt", rp.expires_at AS "expiresAt", rp.status
           FROM ready_portions rp JOIN products p ON p.id=rp.product_id WHERE rp.store_id=$1 ORDER BY rp.created_at DESC LIMIT 50`, [a.storeId])).rows;
    });
  }

  // ===== Stok modifier (nonaktif bawaan) =====
  @Get('modifier-stock') @RequirePermissions('inventory.view')
  async modifierStock(@CurrentActor() a: Actor) {
    const enabled = (await this.db.query<{ e: boolean }>('SELECT modifier_stock_enabled AS e FROM stores WHERE id=$1', [a.storeId])).rows[0].e;
    const modifiers = (await this.db.query(
      `SELECT m.id AS "modifierId", g.name AS "groupName", m.name, m.price_delta AS "priceDelta",
              COALESCE((SELECT json_agg(json_build_object('ingredientId', s.ingredient_id, 'name', i.name, 'effect', s.effect, 'unitCode', s.unit_code, 'quantity', s.quantity,
                          'baseQuantity', s.base_quantity, 'baseUnit', i.base_unit) ORDER BY i.name)
                          FROM modifier_stock_items s JOIN ingredients i ON i.id=s.ingredient_id WHERE s.modifier_id=m.id), '[]'::json) AS items
         FROM modifiers m JOIN modifier_groups g ON g.id=m.group_id WHERE g.store_id=$1 AND m.is_active ORDER BY g.name, m.name`, [a.storeId])).rows;
    return { enabled, modifiers };
  }

  @Put('modifier-stock/enabled') @RequirePermissions('inventory.approve')
  async setModifierStockEnabled(@CurrentActor() a: Actor, @Body() dto: ModStockEnabledDto) {
    return this.db.tx(async (c) => {
      const old = (await c.query<{ e: boolean }>('SELECT modifier_stock_enabled AS e FROM stores WHERE id=$1 FOR UPDATE', [a.storeId])).rows[0].e;
      await c.query('UPDATE stores SET modifier_stock_enabled=$2 WHERE id=$1', [a.storeId, dto.enabled]);
      if (old !== dto.enabled) await this.audit.log(a, a.storeId, 'recipe.modifier_stock_toggled', 'store', a.storeId, { from: old, to: dto.enabled }, c);
      return { enabled: dto.enabled };
    });
  }

  @Put('modifier-stock/:modifierId') @RequirePermissions('inventory.manage')
  async saveModifierStock(@CurrentActor() a: Actor, @Param('modifierId', ParseUUIDPipe) modifierId: string, @Body() dto: ModStockDto) {
    if (new Set(dto.items.map((i) => i.ingredientId)).size !== dto.items.length) throw badRequest('DUPLICATE_INGREDIENT', 'Satu bahan hanya boleh muncul sekali per modifier');
    return this.db.tx(async (c) => {
      const m = (await c.query('SELECT 1 FROM modifiers m JOIN modifier_groups g ON g.id=m.group_id WHERE m.id=$1 AND g.store_id=$2', [modifierId, a.storeId])).rows[0];
      if (!m) throw notFound('Modifier');
      await c.query('DELETE FROM modifier_stock_items WHERE modifier_id=$1', [modifierId]);
      for (const it of dto.items) {
        const b = await toBase(c, a.storeId, it.ingredientId, it.unitCode, it.quantity);
        await c.query('INSERT INTO modifier_stock_items(modifier_id, ingredient_id, effect, unit_code, quantity, factor_to_base, base_quantity) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [modifierId, it.ingredientId, it.effect, b.unit, it.quantity, b.factor, b.baseQty]);
      }
      await this.audit.log(a, a.storeId, 'recipe.modifier_stock_saved', 'modifier', modifierId, { lines: dto.items.length }, c);
      return { modifierId, lines: dto.items.length };
    });
  }

  @Get('settings') @RequirePermissions('inventory.view')
  async settings(@CurrentActor() a: Actor) {
    const r = (await this.db.query<{ m: number }>('SELECT ready_portion_hold_minutes AS m FROM stores WHERE id=$1', [a.storeId])).rows[0];
    return { readyPortionHoldMinutes: r.m };
  }

  @Put('settings') @RequirePermissions('inventory.approve')
  async setSettings(@CurrentActor() a: Actor, @Body() dto: HoldDto) {
    return this.db.tx(async (c) => {
      const old = (await c.query<{ m: number }>('SELECT ready_portion_hold_minutes AS m FROM stores WHERE id=$1 FOR UPDATE', [a.storeId])).rows[0].m;
      await c.query('UPDATE stores SET ready_portion_hold_minutes=$2 WHERE id=$1', [a.storeId, dto.readyPortionHoldMinutes]);
      await this.audit.log(a, a.storeId, 'recipe.hold_setting_changed', 'store', a.storeId, { from: old, to: dto.readyPortionHoldMinutes }, c);
      return { readyPortionHoldMinutes: dto.readyPortionHoldMinutes };
    });
  }

  @Put(':productId') @RequirePermissions('inventory.manage')
  async save(@CurrentActor() a: Actor, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: RecipeDto) {
    if (new Set(dto.items.map((i) => i.ingredientId)).size !== dto.items.length) throw badRequest('DUPLICATE_INGREDIENT', 'Satu bahan hanya boleh muncul sekali dalam resep');
    return this.db.tx(async (c) => {
      const p = (await c.query('SELECT 1 FROM products WHERE id=$1 AND store_id=$2', [productId, a.storeId])).rows[0];
      if (!p) throw notFound('Produk');
      const r = (await c.query<{ id: string }>(
        `INSERT INTO recipes(store_id, product_id) VALUES ($1,$2)
         ON CONFLICT (product_id) DO UPDATE SET status='DRAFT', confirmed_by=NULL, confirmed_at=NULL, updated_at=now() RETURNING id`, [a.storeId, productId])).rows[0];
      await c.query('DELETE FROM recipe_items WHERE recipe_id=$1', [r.id]);
      for (const it of dto.items) {
        const b = await toBase(c, a.storeId, it.ingredientId, it.unitCode, it.quantity);
        await c.query('INSERT INTO recipe_items(recipe_id, ingredient_id, unit_code, quantity, factor_to_base, base_quantity) VALUES ($1,$2,$3,$4,$5,$6)',
          [r.id, it.ingredientId, b.unit, it.quantity, b.factor, b.baseQty]);
      }
      await this.audit.log(a, a.storeId, 'recipe.saved', 'recipe', r.id, { productId, lines: dto.items.length }, c);
      return (await c.query(`${RECIPE_SQL} AND p.id=$2`, [a.storeId, productId])).rows[0];
    });
  }

  @Post(':productId/confirm') @HttpCode(200) @RequirePermissions('inventory.approve')
  async confirm(@CurrentActor() a: Actor, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.db.tx(async (c) => {
      const r = (await c.query<{ id: string; n: number }>(
        `SELECT r.id, (SELECT count(*) FROM recipe_items WHERE recipe_id=r.id)::int AS n FROM recipes r WHERE r.product_id=$1 AND r.store_id=$2 FOR UPDATE`, [productId, a.storeId])).rows[0];
      if (!r) throw notFound('Resep');
      if (r.n === 0) throw badRequest('RECIPE_EMPTY', 'Resep belum punya bahan');
      await c.query(`UPDATE recipes SET status='CONFIRMED', confirmed_by=$2, confirmed_at=now(), updated_at=now() WHERE id=$1`, [r.id, a.id]);
      await this.audit.log(a, a.storeId, 'recipe.confirmed', 'recipe', r.id, { productId }, c);
      return (await c.query(`${RECIPE_SQL} AND p.id=$2`, [a.storeId, productId])).rows[0];
    });
  }

  @Post(':productId/unconfirm') @HttpCode(200) @RequirePermissions('inventory.approve')
  async unconfirm(@CurrentActor() a: Actor, @Param('productId', ParseUUIDPipe) productId: string) {
    return this.db.tx(async (c) => {
      const r = (await c.query<{ id: string }>(`UPDATE recipes SET status='DRAFT', confirmed_by=NULL, confirmed_at=NULL, updated_at=now() WHERE product_id=$1 AND store_id=$2 RETURNING id`, [productId, a.storeId])).rows[0];
      if (!r) throw notFound('Resep');
      await this.audit.log(a, a.storeId, 'recipe.unconfirmed', 'recipe', r.id, { productId }, c);
      return (await c.query(`${RECIPE_SQL} AND p.id=$2`, [a.storeId, productId])).rows[0];
    });
  }
}

@Module({ controllers: [RecipesController], providers: [RecipeStockService], exports: [RecipeStockService] })
export class RecipesModule {}

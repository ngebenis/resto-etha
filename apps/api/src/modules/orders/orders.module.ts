import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PoolClient } from 'pg';
import { WS_EVENTS } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor, CurrentActor, hasPerm, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { RecipesModule, RecipeStockService } from '../recipes/recipes.module';
import { loadOrder, recalcOrder, syncTableStatus } from './order.queries';
import { MergeDto, SplitDto, SplitMergeService } from './split-merge.service';

export class OpenOrderDto {
  @IsUUID() id!: string;
  @IsOptional() @IsUUID() tableId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(500) guestCount?: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
export class NewItemDto {
  @IsUUID() id!: string;
  @IsUUID() productId!: string;
  @IsInt() @Min(1) @Max(999) quantity!: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) modifierIds?: string[];
}
class SendDto {
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID(undefined, { each: true }) usePortionItemIds?: string[];
}
class AddItemsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => NewItemDto) items!: NewItemDto[];
}
export class PatchItemDto {
  @IsOptional() @IsInt() @Min(1) @Max(999) quantity?: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
class ReasonDto {
  @IsString() @MinLength(3) @MaxLength(200) reason!: string;
}
class MoveTableDto {
  @IsUUID() toTableId!: string;
}
class PatchOrderDto {
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsInt() @Min(1) @Max(500) guestCount?: number;
  @IsOptional() @IsInt() @Min(0) discount?: number;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) discountReason?: string;
}

interface Pending {
  type: string;
  entityId: string;
  payload: unknown;
}

@Injectable()
export class OrdersService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway, private readonly recipes: RecipeStockService) {}

  private flush(storeId: string, events: Pending[]) {
    for (const e of events) this.ws.emit(storeId, e.type, e.entityId, e.payload);
  }

  private async orderEvent(c: PoolClient, a: Actor, orderId: string, type: string, payload: Record<string, unknown> = {}) {
    await c.query('INSERT INTO order_events(order_id, event_type, actor_user_id, device_id, payload) VALUES ($1,$2,$3,$4,$5)', [orderId, type, a.id, a.deviceId, JSON.stringify(payload)]);
  }

  private async lockOrder(c: PoolClient, a: Actor, id: string) {
    const o = (await c.query<{ id: string; status: string; table_id: string | null }>(
      'SELECT id, status, table_id FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!o) throw notFound('Order');
    return o;
  }

  private requireOpen(o: { status: string }) {
    if (o.status !== 'OPEN') throw conflict('ORDER_NOT_OPEN', `Order berstatus ${o.status}, tidak dapat diubah`);
  }

  async get(a: Actor, id: string) {
    const o = await loadOrder(this.db, a.storeId, id);
    if (!o) throw notFound('Order');
    return o;
  }

  async list(a: Actor, status?: string) {
    const rows = (await this.db.query(
      `SELECT o.id, o.order_no AS "orderNo", t.table_number AS "tableNumber", t.table_label AS "tableLabel", o.status, o.total, o.refunded_amount AS "refundedAmount", o.created_at AS "createdAt"
         FROM orders o LEFT JOIN dining_tables t ON t.id=o.table_id
        WHERE o.store_id=$1 AND ($2::text IS NULL OR o.status=$2) AND ($2::text IS NOT NULL OR o.status IN ('OPEN','WAITING_PAYMENT'))
        ORDER BY o.created_at DESC LIMIT 200`, [a.storeId, status ?? null])).rows;
    return rows;
  }

  /** Idempotent: id yang sama mengembalikan order yang sama. Meja dengan order aktif lain -> 409. */
  async open(a: Actor, dto: OpenOrderDto, meta?: { createdAtDevice?: string; offline?: boolean }) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const same = (await c.query('SELECT 1 FROM orders WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rowCount;
      if (same) return;
      if (dto.tableId) {
        const t = (await c.query<{ status: string }>('SELECT status FROM dining_tables WHERE id=$1 AND store_id=$2 FOR UPDATE', [dto.tableId, a.storeId])).rows[0];
        if (!t) throw notFound('Meja');
        if (t.status === 'DISABLED') throw conflict('TABLE_DISABLED', 'Meja nonaktif');
        const active = (await c.query<{ id: string }>(`SELECT id FROM orders WHERE table_id=$1 AND status IN ('OPEN','WAITING_PAYMENT')`, [dto.tableId])).rows[0];
        if (active) throw conflict('TABLE_OCCUPIED', 'Meja sudah memiliki order aktif', [{ activeOrderId: active.id }]);
      }
      const cnt = (await c.query<{ last_value: number; d: string }>(
        `INSERT INTO order_counters(store_id, day, last_value)
         SELECT $1, (now() AT TIME ZONE s.timezone)::date, 1 FROM stores s WHERE s.id=$1
         ON CONFLICT (store_id, day) DO UPDATE SET last_value = order_counters.last_value + 1
         RETURNING last_value, to_char(day,'YYMMDD') AS d`, [a.storeId])).rows[0];
      const orderNo = `${cnt.d}-${String(cnt.last_value).padStart(3, '0')}`;
      await c.query(
        `INSERT INTO orders(id, store_id, order_no, table_id, guest_count, note, created_by, device_id, created_at_device) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [dto.id, a.storeId, orderNo, dto.tableId ?? null, dto.guestCount ?? null, dto.note ?? null, a.id, a.deviceId, meta?.createdAtDevice ?? null]);
      if (dto.tableId) await c.query(`UPDATE dining_tables SET status='OCCUPIED', updated_at=now() WHERE id=$1`, [dto.tableId]);
      await this.orderEvent(c, a, dto.id, 'ORDER_CREATED', { tableId: dto.tableId ?? null });
      await this.audit.log(a, a.storeId, 'order.created', 'order', dto.id, { orderNo, tableId: dto.tableId ?? null, offline: meta?.offline ?? false, createdAtDevice: meta?.createdAtDevice }, c);
      events.push({ type: WS_EVENTS.ORDER_CREATED, entityId: dto.id, payload: { orderId: dto.id, tableId: dto.tableId ?? null } });
      if (dto.tableId) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: dto.tableId, payload: { tableId: dto.tableId, status: 'OCCUPIED', orderId: dto.id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, dto.id);
  }

  async addItems(a: Actor, id: string, dto: AddItemsDto, opts?: { seenPrices?: Record<string, number>; offline?: boolean }) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      this.requireOpen(o);
      for (const it of dto.items) {
        const exists = (await c.query<{ order_id: string }>('SELECT order_id FROM order_items WHERE id=$1', [it.id])).rows[0];
        if (exists) {
          if (exists.order_id !== id) throw conflict('ID_CONFLICT', 'ID item sudah dipakai order lain');
          continue; // retry yang sama: abaikan (idempotent)
        }
        const p = (await c.query<{ name: string; price: number; is_available: boolean; is_active: boolean }>(
          'SELECT name, price, is_available, is_active FROM products WHERE id=$1 AND store_id=$2', [it.productId, a.storeId])).rows[0];
        if (!p || !p.is_active) throw notFound('Produk');
        if (!p.is_available) throw conflict('PRODUCT_UNAVAILABLE', `${p.name} sedang tidak tersedia`);
        const mods = await this.resolveModifiers(c, it.productId, it.modifierIds ?? []);
        const modSum = mods.reduce((s, m) => s + m.price_delta, 0);
        // Harga yang dilihat perangkat offline dihormati HANYA jika pernah menjadi harga sah produk; item ditandai untuk ditinjau.
        let basePrice = p.price;
        let priceFlag: string | null = null;
        const seen = opts?.seenPrices?.[it.id];
        if (seen !== undefined && seen !== p.price) {
          const known = (await c.query('SELECT 1 FROM product_price_history WHERE product_id=$1 AND new_price=$2', [it.productId, seen])).rowCount;
          if (!known) throw badRequest('PRICE_NOT_RECOGNIZED', `Harga ${p.name} yang tercatat di perangkat tidak dikenal. Muat ulang menu.`);
          basePrice = seen;
          priceFlag = 'OFFLINE_PRICE_DIFFERS';
          await this.orderEvent(c, a, id, 'PRICE_DIFFERS_OFFLINE', { itemId: it.id, productId: it.productId, seenPrice: seen, currentPrice: p.price });
        }
        const lineTotal = (basePrice + modSum) * it.quantity;
        await c.query(
          `INSERT INTO order_items(id, order_id, product_id, product_name, unit_price, quantity, note, line_total, price_flag) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [it.id, id, it.productId, p.name, basePrice + modSum, it.quantity, it.note ?? null, lineTotal, priceFlag]);
        for (const m of mods) {
          await c.query('INSERT INTO order_item_modifiers(order_item_id, modifier_id, name, price_delta) VALUES ($1,$2,$3,$4)', [it.id, m.id, m.name, m.price_delta]);
        }
        await this.orderEvent(c, a, id, 'ITEM_ADDED', { itemId: it.id, productId: it.productId, quantity: it.quantity, unitPrice: basePrice + modSum, offline: opts?.offline ?? false });
        events.push({ type: WS_EVENTS.ORDER_ITEM_ADDED, entityId: id, payload: { orderId: id, itemId: it.id } });
      }
      await recalcOrder(c, id, a.storeId);
      await this.audit.log(a, a.storeId, 'order.items_added', 'order', id, { count: dto.items.length }, c);
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }

  private async resolveModifiers(c: PoolClient, productId: string, ids: string[]) {
    if (!ids.length) {
      const required = (await c.query(
        `SELECT 1 FROM product_modifier_groups pg JOIN modifier_groups g ON g.id=pg.group_id WHERE pg.product_id=$1 AND g.min_select > 0`, [productId])).rowCount;
      if (required) throw badRequest('MODIFIER_REQUIRED', 'Modifier wajib dipilih');
      return [];
    }
    const rows = (await c.query<{ id: string; name: string; price_delta: number; group_id: string }>(
      `SELECT m.id, m.name, m.price_delta, m.group_id FROM modifiers m
         JOIN product_modifier_groups pg ON pg.group_id = m.group_id AND pg.product_id = $1
        WHERE m.id = ANY($2::uuid[]) AND m.is_active`, [productId, ids])).rows;
    if (rows.length !== new Set(ids).size) throw badRequest('MODIFIER_INVALID', 'Modifier tidak valid untuk produk ini');
    const groups = (await c.query<{ id: string; min_select: number; max_select: number }>(
      `SELECT g.id, g.min_select, g.max_select FROM product_modifier_groups pg JOIN modifier_groups g ON g.id=pg.group_id WHERE pg.product_id=$1`, [productId])).rows;
    for (const g of groups) {
      const n = rows.filter((r) => r.group_id === g.id).length;
      if (n < g.min_select || n > g.max_select) throw badRequest('MODIFIER_INVALID', 'Jumlah modifier tidak sesuai aturan grup');
    }
    return rows;
  }

  async patchItem(a: Actor, id: string, itemId: string, dto: PatchItemDto) {
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      this.requireOpen(o);
      const it = (await c.query<{ status: string; unit_price: number; quantity: number }>(
        'SELECT status, unit_price, quantity FROM order_items WHERE id=$1 AND order_id=$2 FOR UPDATE', [itemId, id])).rows[0];
      if (!it) throw notFound('Item');
      if (it.status !== 'DRAFT') throw conflict('ITEM_ALREADY_SENT', 'Item sudah dikirim ke dapur. Batalkan item (dengan alasan) lalu tambahkan baru.');
      const qty = dto.quantity ?? it.quantity;
      await c.query('UPDATE order_items SET quantity=$2, note=COALESCE($3,note), line_total=$4 WHERE id=$1', [itemId, qty, dto.note ?? null, it.unit_price * qty]);
      await recalcOrder(c, id, a.storeId);
      await this.orderEvent(c, a, id, 'ITEM_UPDATED', { itemId, quantity: qty });
    });
    this.flush(a.storeId, [{ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } }]);
    return this.get(a, id);
  }

  async cancelItem(a: Actor, id: string, itemId: string, reason: string, opts?: { draftOnly?: boolean }) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      this.requireOpen(o);
      const it = (await c.query<{ status: string; product_name: string }>('SELECT status, product_name FROM order_items WHERE id=$1 AND order_id=$2 FOR UPDATE', [itemId, id])).rows[0];
      if (!it) throw notFound('Item');
      if (it.status === 'CANCELLED') return;
      if (opts?.draftOnly && it.status !== 'DRAFT') throw conflict('ITEM_ALREADY_SENT', 'Item sudah dikirim ke dapur oleh perangkat lain; pembatalan offline ditolak');
      if (it.status === 'SENT') {
        if (!hasPerm(a, 'order.cancel_item')) throw forbidden('Membatalkan item yang sudah dikirim ke dapur membutuhkan izin supervisor');
        const k = (await c.query<{ id: string; status: string }>('SELECT id, status FROM kitchen_ticket_items WHERE order_item_id=$1 FOR UPDATE', [itemId])).rows[0];
        if (k?.status === 'SERVED') throw conflict('ITEM_ALREADY_SERVED', 'Item sudah disajikan; gunakan proses koreksi/refund');
        if (k) {
          const info = (await c.query<{ product_id: string; quantity: number; ready_at: string }>(
            `SELECT i.product_id, i.quantity, k.status_changed_at::text AS ready_at FROM order_items i JOIN kitchen_ticket_items k ON k.order_item_id=i.id WHERE i.id=$1`, [itemId])).rows[0];
          await this.recipes.releaseOnCancel(c, a, { id: itemId, productId: info.product_id, quantity: info.quantity, kitchenStatus: k.status, readyAt: info.ready_at });
          await c.query(`UPDATE kitchen_ticket_items SET status='CANCELLED', status_changed_by=$2, status_changed_at=now() WHERE id=$1`, [k.id, a.id]);
          events.push({ type: WS_EVENTS.KITCHEN_ITEM_STATUS_CHANGED, entityId: k.id, payload: { orderId: id, orderItemId: itemId, status: 'CANCELLED', name: it.product_name } });
        }
      }
      await c.query(`UPDATE order_items SET status='CANCELLED', cancel_reason=$2, cancelled_by=$3, cancelled_at=now() WHERE id=$1`, [itemId, reason, a.id]);
      await recalcOrder(c, id, a.storeId);
      await this.orderEvent(c, a, id, 'ITEM_CANCELLED', { itemId, reason, wasSent: it.status === 'SENT' });
      await this.audit.log(a, a.storeId, 'order.item_cancelled', 'order_item', itemId, { orderId: id, reason, wasSent: it.status === 'SENT' }, c);
      events.push({ type: WS_EVENTS.ORDER_ITEM_CANCELLED, entityId: id, payload: { orderId: id, itemId } });
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }

  portionOffers(a: Actor, id: string) {
    return this.db.tx(async (c) => { await this.lockOrder(c, a, id); return this.recipes.offers(c, a, id); });
  }

  /** Kirim item DRAFT ke dapur. Pengiriman ke-2 dst. untuk station yang sama menjadi tiket tambahan (delta). */
  async send(a: Actor, id: string, usePortionItemIds: string[] = []) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      this.requireOpen(o);
      const drafts = (await c.query<{ id: string; station_id: string | null }>(
        `SELECT i.id, p.station_id FROM order_items i JOIN products p ON p.id=i.product_id WHERE i.order_id=$1 AND i.status='DRAFT' ORDER BY i.created_at, i.id`, [id])).rows;
      if (!drafts.length) throw conflict('NOTHING_TO_SEND', 'Tidak ada item baru untuk dikirim');
      const defaultStation = (await c.query<{ id: string }>('SELECT id FROM kitchen_stations WHERE store_id=$1 AND is_active ORDER BY (name=\'Dapur Utama\') DESC, name LIMIT 1', [a.storeId])).rows[0]?.id;
      const byStation = new Map<string, string[]>();
      for (const d of drafts) {
        const st = d.station_id ?? defaultStation;
        if (!st) throw conflict('NO_KITCHEN_STATION', 'Belum ada stasiun dapur aktif');
        byStation.set(st, [...(byStation.get(st) ?? []), d.id]);
      }
      for (const [station, itemIds] of byStation) {
        const batch = (await c.query<{ n: number }>('SELECT COALESCE(MAX(batch_no),0)+1 AS n FROM kitchen_tickets WHERE order_id=$1 AND station_id=$2', [id, station])).rows[0].n;
        const ticket = (await c.query<{ id: string }>(
          'INSERT INTO kitchen_tickets(store_id, station_id, order_id, batch_no, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [a.storeId, station, id, batch, a.id])).rows[0];
        for (const itemId of itemIds) {
          await c.query('INSERT INTO kitchen_ticket_items(ticket_id, order_item_id, status_changed_by) VALUES ($1,$2,$3)', [ticket.id, itemId, a.id]);
        }
        events.push({ type: WS_EVENTS.KITCHEN_TICKET_CREATED, entityId: ticket.id, payload: { ticketId: ticket.id, orderId: id, stationId: station, batchNo: batch, additional: batch > 1 } });
      }
      await c.query(`UPDATE order_items SET status='SENT' WHERE order_id=$1 AND status='DRAFT'`, [id]);
      const orderNo = (await c.query<{ order_no: string }>('SELECT order_no FROM orders WHERE id=$1', [id])).rows[0].order_no;
      const full = (await c.query<{ id: string; product_id: string; name: string; quantity: number }>(
        `SELECT id, product_id, product_name AS name, quantity FROM order_items WHERE id = ANY($1::uuid[])`, [drafts.map((d) => d.id)])).rows;
      await this.recipes.afterSend(c, a, { id, orderNo }, full.map((f) => ({ id: f.id, productId: f.product_id, name: f.name, quantity: f.quantity })), usePortionItemIds);
      await c.query('UPDATE orders SET version=version+1, updated_at=now() WHERE id=$1', [id]);
      await this.orderEvent(c, a, id, 'SENT_TO_KITCHEN', { itemIds: drafts.map((d) => d.id) });
      await this.audit.log(a, a.storeId, 'order.sent_to_kitchen', 'order', id, { items: drafts.length }, c);
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }

  async patchOrder(a: Actor, id: string, dto: PatchOrderDto) {
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      this.requireOpen(o);
      if (dto.discount !== undefined) {
        if (!hasPerm(a, 'order.discount')) throw forbidden('Diskon membutuhkan izin khusus');
        if (dto.discount > 0 && !dto.discountReason) throw badRequest('DISCOUNT_REASON_REQUIRED', 'Alasan diskon wajib diisi');
        const sub = (await c.query<{ subtotal: number }>('SELECT subtotal FROM orders WHERE id=$1', [id])).rows[0].subtotal;
        if (dto.discount > sub) throw badRequest('DISCOUNT_TOO_LARGE', 'Diskon melebihi subtotal');
        await c.query('UPDATE orders SET discount=$2 WHERE id=$1', [id, dto.discount]);
        await this.audit.log(a, a.storeId, 'order.discount_changed', 'order', id, { discount: dto.discount, reason: dto.discountReason }, c);
        await this.orderEvent(c, a, id, 'DISCOUNT_CHANGED', { discount: dto.discount, reason: dto.discountReason });
      }
      await c.query('UPDATE orders SET note=COALESCE($2,note), guest_count=COALESCE($3,guest_count) WHERE id=$1', [id, dto.note ?? null, dto.guestCount ?? null]);
      await recalcOrder(c, id, a.storeId);
    });
    this.flush(a.storeId, [{ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } }]);
    return this.get(a, id);
  }

  async moveTable(a: Actor, id: string, toTableId: string) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      if (!['OPEN', 'WAITING_PAYMENT'].includes(o.status)) throw conflict('ORDER_NOT_ACTIVE', 'Order sudah selesai');
      if (o.table_id === toTableId) return;
      const rel = (await c.query(`SELECT 1 FROM orders WHERE (split_from_order_id=$1 OR id=(SELECT split_from_order_id FROM orders WHERE id=$1)) AND status IN ('OPEN','WAITING_PAYMENT')`, [id])).rowCount;
      if (rel) throw conflict('SPLIT_GROUP_MOVE', 'Tagihan ini dipisah dari/ke order lain di meja yang sama; gabungkan dulu sebelum pindah meja');
      const ids = [o.table_id, toTableId].filter(Boolean).sort(); // urutan lock konsisten, hindari deadlock
      await c.query('SELECT 1 FROM dining_tables WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
      const to = (await c.query<{ status: string }>('SELECT status FROM dining_tables WHERE id=$1 AND store_id=$2', [toTableId, a.storeId])).rows[0];
      if (!to) throw notFound('Meja tujuan');
      if (to.status !== 'EMPTY') throw conflict('TABLE_NOT_EMPTY', 'Meja tujuan tidak kosong');
      if (o.table_id) await c.query(`UPDATE dining_tables SET status='EMPTY', updated_at=now() WHERE id=$1`, [o.table_id]);
      await c.query('UPDATE dining_tables SET status=$2, updated_at=now() WHERE id=$1', [toTableId, o.status === 'OPEN' ? 'OCCUPIED' : 'WAITING_PAYMENT']);
      await c.query('UPDATE orders SET table_id=$2, version=version+1, updated_at=now() WHERE id=$1', [id, toTableId]);
      await c.query('INSERT INTO order_table_history(order_id, from_table_id, to_table_id, moved_by) VALUES ($1,$2,$3,$4)', [id, o.table_id, toTableId, a.id]);
      await this.orderEvent(c, a, id, 'TABLE_MOVED', { from: o.table_id, to: toTableId });
      await this.audit.log(a, a.storeId, 'order.table_moved', 'order', id, { from: o.table_id, to: toTableId }, c);
      if (o.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: o.table_id, payload: { tableId: o.table_id, status: 'EMPTY' } });
      events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: toTableId, payload: { tableId: toTableId, status: o.status === 'OPEN' ? 'OCCUPIED' : 'WAITING_PAYMENT', orderId: id } });
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }

  /** Tutup pesanan untuk penagihan: harga & charge dibekukan sebagai snapshot. */
  async checkout(a: Actor, id: string) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      if (o.status === 'WAITING_PAYMENT') return;
      this.requireOpen(o);
      const unsent = (await c.query(`SELECT 1 FROM order_items WHERE order_id=$1 AND status='DRAFT'`, [id])).rowCount;
      if (unsent) throw conflict('UNSENT_ITEMS', 'Masih ada item yang belum dikirim ke dapur');
      const t = await recalcOrder(c, id, a.storeId);
      if (t.total <= 0) throw conflict('EMPTY_ORDER', 'Tidak ada tagihan untuk dibayar');
      await c.query(`UPDATE orders SET status='WAITING_PAYMENT' WHERE id=$1`, [id]);
      const tStatus = await syncTableStatus(c, o.table_id);
      await this.orderEvent(c, a, id, 'CHECKOUT', { total: t.total });
      await this.audit.log(a, a.storeId, 'order.checkout', 'order', id, { total: t.total }, c);
      if (o.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: o.table_id, payload: { tableId: o.table_id, status: tStatus, orderId: id } });
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }

  /** Buka kembali tagihan (mis. pelanggan menambah pesanan). Ditolak jika ada QRIS menunggu verifikasi. */
  async reopen(a: Actor, id: string) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      if (o.status !== 'WAITING_PAYMENT') throw conflict('ORDER_NOT_WAITING', 'Order tidak sedang menunggu pembayaran');
      const pend = (await c.query(`SELECT 1 FROM payments WHERE order_id=$1 AND status='PENDING_VERIFICATION'`, [id])).rowCount;
      if (pend) throw conflict('PAYMENT_PENDING', 'Ada pembayaran QRIS yang menunggu verifikasi');
      await c.query(`UPDATE orders SET status='OPEN', version=version+1, updated_at=now() WHERE id=$1`, [id]);
      await syncTableStatus(c, o.table_id);
      await this.orderEvent(c, a, id, 'REOPENED');
      await this.audit.log(a, a.storeId, 'order.reopened', 'order', id, {}, c);
      if (o.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: o.table_id, payload: { tableId: o.table_id, status: 'OCCUPIED', orderId: id } });
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }

  async cancelOrder(a: Actor, id: string, reason: string) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const o = await this.lockOrder(c, a, id);
      if (o.status === 'CANCELLED') return;
      if (o.status === 'PAID') throw conflict('ORDER_PAID', 'Order sudah dibayar; gunakan proses koreksi/refund');
      const hasPay = (await c.query(`SELECT 1 FROM payments WHERE order_id=$1 AND status IN ('VERIFIED','PENDING_VERIFICATION')`, [id])).rowCount;
      if (hasPay) throw conflict('PAYMENT_EXISTS', 'Order memiliki pembayaran; tidak dapat dibatalkan');
      const sent = (await c.query(`SELECT 1 FROM order_items WHERE order_id=$1 AND status='SENT'`, [id])).rowCount;
      if (sent && !hasPerm(a, 'order.cancel_item')) throw forbidden('Membatalkan order yang sudah dikirim ke dapur membutuhkan izin supervisor');
      const sentItems = (await c.query<{ id: string; product_id: string; quantity: number; kstatus: string | null; ready_at: string | null }>(
        `SELECT i.id, i.product_id, i.quantity, k.status AS kstatus, k.status_changed_at::text AS ready_at FROM order_items i
           LEFT JOIN kitchen_ticket_items k ON k.order_item_id=i.id WHERE i.order_id=$1 AND i.status='SENT' AND COALESCE(k.status,'') <> 'SERVED'`, [id])).rows;
      for (const it of sentItems) await this.recipes.releaseOnCancel(c, a, { id: it.id, productId: it.product_id, quantity: it.quantity, kitchenStatus: it.kstatus, readyAt: it.ready_at });
      await c.query(`UPDATE kitchen_ticket_items SET status='CANCELLED', status_changed_by=$2, status_changed_at=now()
                       WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id=$1) AND status <> 'SERVED'`, [id, a.id]);
      await c.query(`UPDATE order_items SET status='CANCELLED', cancel_reason=$2, cancelled_by=$3, cancelled_at=now() WHERE order_id=$1 AND status <> 'CANCELLED'`, [id, reason, a.id]);
      await c.query(`UPDATE orders SET status='CANCELLED', closed_at=now(), version=version+1, updated_at=now() WHERE id=$1`, [id]);
      await recalcOrder(c, id, a.storeId);
      const tStatus = await syncTableStatus(c, o.table_id);
      await this.orderEvent(c, a, id, 'ORDER_CANCELLED', { reason });
      await this.audit.log(a, a.storeId, 'order.cancelled', 'order', id, { reason }, c);
      if (o.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: o.table_id, payload: { tableId: o.table_id, status: tStatus } });
      events.push({ type: WS_EVENTS.ORDER_CLOSED, entityId: id, payload: { orderId: id, status: 'CANCELLED' } });
    });
    this.flush(a.storeId, events);
    return this.get(a, id);
  }
}

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly svc: OrdersService, private readonly sm: SplitMergeService) {}

  @Post(':id/split') @HttpCode(200) @RequirePermissions('order.split_merge')
  split(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SplitDto) { return this.sm.split(a, id, dto); }
  @Post(':id/merge') @HttpCode(200) @RequirePermissions('order.split_merge')
  merge(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MergeDto) { return this.sm.merge(a, id, dto); }

  @Get() @RequirePermissions('table.view')
  list(@CurrentActor() a: Actor, @Query('status') status?: string) { return this.svc.list(a, status); }

  @Get(':id') @RequirePermissions('table.view')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.get(a, id); }

  @Post() @HttpCode(200) @RequirePermissions('order.create')
  open(@CurrentActor() a: Actor, @Body() dto: OpenOrderDto) { return this.svc.open(a, dto); }

  @Patch(':id') @RequirePermissions('order.update')
  patch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchOrderDto) { return this.svc.patchOrder(a, id, dto); }

  @Post(':id/items') @HttpCode(200) @RequirePermissions('order.update')
  addItems(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddItemsDto) { return this.svc.addItems(a, id, dto); }

  @Patch(':id/items/:itemId') @RequirePermissions('order.update')
  patchItem(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() dto: PatchItemDto) { return this.svc.patchItem(a, id, itemId, dto); }

  @Post(':id/items/:itemId/cancel') @HttpCode(200) @RequirePermissions('order.update')
  cancelItem(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() dto: ReasonDto) { return this.svc.cancelItem(a, id, itemId, dto.reason); }

  @Post(':id/send') @HttpCode(200) @RequirePermissions('order.update')
  send(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendDto) { return this.svc.send(a, id, dto?.usePortionItemIds ?? []); }

  /** Item draft yang bisa memakai porsi siap saji (item matang yang dibatalkan, belum lewat batas waktu). */
  @Get(':id/portion-offers') @RequirePermissions('order.update')
  portionOffers(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.portionOffers(a, id); }

  @Post(':id/move-table') @HttpCode(200) @RequirePermissions('order.move_table')
  move(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveTableDto) { return this.svc.moveTable(a, id, dto.toTableId); }

  @Post(':id/checkout') @HttpCode(200) @RequirePermissions('order.update')
  checkout(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.checkout(a, id); }

  @Post(':id/reopen') @HttpCode(200) @RequirePermissions('order.update')
  reopen(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.reopen(a, id); }

  @Post(':id/cancel') @HttpCode(200) @RequirePermissions('order.update')
  cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.cancelOrder(a, id, dto.reason); }
}

@Module({ imports: [RecipesModule], controllers: [OrdersController], providers: [OrdersService, SplitMergeService], exports: [OrdersService] })
export class OrdersModule {}

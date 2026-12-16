import { Injectable } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';
import { PoolClient } from 'pg';
import { WS_EVENTS } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { loadOrder, recalcOrder, syncTableStatus } from './order.queries';

export class SplitDto {
  /** ID order baru (dibuat client agar kirim ulang idempoten). */
  @IsUUID() newOrderId!: string;
  /** Item (baris) yang dipindah ke tagihan baru. Satu baris dipindah utuh. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsUUID(undefined, { each: true }) itemIds!: string[];
}
export class MergeDto {
  /** Order yang digabung KE order pada URL. Order sumber menjadi MERGED. */
  @IsUUID() sourceOrderId!: string;
}

interface Pending { type: string; entityId: string; payload: unknown }
interface OrderRow { id: string; status: string; table_id: string | null; discount: number; order_no: string; split_from_order_id: string | null }

/**
 * Split per item & merge tagihan. Total uang dijaga: jumlah subtotal semua order sebelum = sesudah.
 * Order dengan diskon ditolak (aturan pembagian diskon belum ditetapkan owner). Hanya order OPEN (belum checkout/bayar).
 */
@Injectable()
export class SplitMergeService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway) {}

  private async lock(c: PoolClient, a: Actor, ids: string[]) {
    const rows = (await c.query<OrderRow>(
      `SELECT id, status, table_id, discount, order_no, split_from_order_id FROM orders WHERE id = ANY($1::uuid[]) AND store_id=$2 ORDER BY id FOR UPDATE`, [ids, a.storeId])).rows;
    if (rows.length !== new Set(ids).size) throw notFound('Order');
    return new Map(rows.map((r) => [r.id, r]));
  }
  private requireMovable(o: OrderRow) {
    if (o.status !== 'OPEN') throw conflict('ORDER_NOT_OPEN', `Order ${o.order_no} berstatus ${o.status}; hanya order terbuka yang bisa dipisah/digabung`);
    if (Number(o.discount) > 0) throw conflict('ORDER_HAS_DISCOUNT', `Order ${o.order_no} memiliki diskon; split/gabung ditolak sampai aturan pembagian diskon ditetapkan`);
  }
  private event(c: PoolClient, a: Actor, orderId: string, type: string, payload: Record<string, unknown>) {
    return c.query('INSERT INTO order_events(order_id, event_type, actor_user_id, device_id, payload) VALUES ($1,$2,$3,$4,$5)', [orderId, type, a.id, a.deviceId, JSON.stringify(payload)]);
  }
  private flush(storeId: string, events: Pending[]) {
    for (const e of events) this.ws.emit(storeId, e.type, e.entityId, e.payload);
  }

  async split(a: Actor, id: string, dto: SplitDto) {
    const events: Pending[] = [];
    const done = await this.db.tx(async (c) => {
      const prev = (await c.query<{ split_from_order_id: string | null }>('SELECT split_from_order_id FROM orders WHERE id=$1 AND store_id=$2', [dto.newOrderId, a.storeId])).rows[0];
      if (prev) {
        if (prev.split_from_order_id !== id) throw conflict('ID_CONFLICT', 'ID order baru sudah dipakai');
        return true; // kirim ulang
      }
      const src = (await this.lock(c, a, [id])).get(id)!;
      this.requireMovable(src);
      const ids = [...new Set(dto.itemIds)];
      const items = (await c.query<{ id: string; status: string }>('SELECT id, status FROM order_items WHERE order_id=$1', [id])).rows;
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const iid of ids) {
        const it = byId.get(iid);
        if (!it) throw badRequest('ITEM_NOT_IN_ORDER', 'Ada item yang bukan bagian dari order ini');
        if (it.status === 'CANCELLED') throw badRequest('ITEM_CANCELLED', 'Item yang sudah dibatalkan tidak bisa dipindah');
      }
      const liveLeft = items.filter((i) => i.status !== 'CANCELLED' && !ids.includes(i.id)).length;
      if (liveLeft === 0) throw conflict('SPLIT_ALL_ITEMS', 'Tidak bisa memindahkan semua item; tagihan asal harus tetap memiliki item');
      const cnt = (await c.query<{ last_value: number; d: string }>(
        `INSERT INTO order_counters(store_id, day, last_value)
         SELECT $1, (now() AT TIME ZONE s.timezone)::date, 1 FROM stores s WHERE s.id=$1
         ON CONFLICT (store_id, day) DO UPDATE SET last_value = order_counters.last_value + 1
         RETURNING last_value, to_char(day,'YYMMDD') AS d`, [a.storeId])).rows[0];
      const orderNo = `${cnt.d}-${String(cnt.last_value).padStart(3, '0')}`;
      await c.query(
        `INSERT INTO orders(id, store_id, order_no, table_id, created_by, device_id, split_from_order_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [dto.newOrderId, a.storeId, orderNo, src.table_id, a.id, a.deviceId, id]);
      await c.query('UPDATE order_items SET order_id=$2 WHERE id = ANY($1::uuid[])', [ids, dto.newOrderId]);
      const before = Number((await c.query<{ s: number }>('SELECT COALESCE(sum(line_total),0)::numeric s FROM order_items WHERE id = ANY($1::uuid[])', [ids])).rows[0].s);
      const ta = await recalcOrder(c, id, a.storeId);
      const tb = await recalcOrder(c, dto.newOrderId, a.storeId);
      if (ta.subtotal + tb.subtotal < before) throw conflict('SPLIT_MISMATCH', 'Total tidak cocok setelah split'); // pengaman; rollback
      const tStatus = await syncTableStatus(c, src.table_id);
      await this.event(c, a, id, 'SPLIT_OUT', { to: dto.newOrderId, itemIds: ids, movedSubtotal: before });
      await this.event(c, a, dto.newOrderId, 'SPLIT_IN', { from: id, itemIds: ids, movedSubtotal: before });
      await this.audit.log(a, a.storeId, 'order.split', 'order', id, { newOrderId: dto.newOrderId, newOrderNo: orderNo, itemIds: ids, movedSubtotal: before, sourceSubtotal: ta.subtotal, newSubtotal: tb.subtotal }, c);
      events.push({ type: WS_EVENTS.ORDER_CREATED, entityId: dto.newOrderId, payload: { orderId: dto.newOrderId, tableId: src.table_id, splitFrom: id } });
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: id, payload: { orderId: id } });
      if (src.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: src.table_id, payload: { tableId: src.table_id, status: tStatus } });
      return false;
    });
    this.flush(a.storeId, events);
    return { source: await loadOrder(this.db, a.storeId, id), created: await loadOrder(this.db, a.storeId, dto.newOrderId), replay: done };
  }

  async merge(a: Actor, id: string, dto: MergeDto) {
    if (dto.sourceOrderId === id) throw badRequest('VALIDATION_ERROR', 'Tidak bisa menggabungkan order dengan dirinya sendiri');
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const prev = (await c.query<{ status: string; merged_into_order_id: string | null }>('SELECT status, merged_into_order_id FROM orders WHERE id=$1 AND store_id=$2', [dto.sourceOrderId, a.storeId])).rows[0];
      if (prev?.status === 'MERGED') {
        if (prev.merged_into_order_id === id) return; // kirim ulang
        throw conflict('ALREADY_MERGED', 'Order sumber sudah digabung ke order lain');
      }
      const m = await this.lock(c, a, [id, dto.sourceOrderId]);
      const target = m.get(id)!, src = m.get(dto.sourceOrderId)!;
      this.requireMovable(target); this.requireMovable(src);
      const moved = (await c.query<{ s: number }>(`SELECT COALESCE(sum(line_total) FILTER (WHERE status <> 'CANCELLED'),0)::numeric s FROM order_items WHERE order_id=$1`, [src.id])).rows[0].s;
      await c.query('UPDATE order_items SET order_id=$2 WHERE order_id=$1', [src.id, target.id]);
      const tt = await recalcOrder(c, target.id, a.storeId);
      await recalcOrder(c, src.id, a.storeId);
      await c.query(`UPDATE orders SET status='MERGED', merged_into_order_id=$2, closed_at=now(), updated_at=now() WHERE id=$1`, [src.id, target.id]);
      const s1 = await syncTableStatus(c, src.table_id);
      const s2 = src.table_id === target.table_id ? s1 : await syncTableStatus(c, target.table_id);
      await this.event(c, a, target.id, 'MERGED_IN', { from: src.id, movedSubtotal: Number(moved) });
      await this.event(c, a, src.id, 'MERGED_OUT', { into: target.id, movedSubtotal: Number(moved) });
      await this.audit.log(a, a.storeId, 'order.merged', 'order', target.id, { sourceOrderId: src.id, sourceOrderNo: src.order_no, movedSubtotal: Number(moved), newSubtotal: tt.subtotal }, c);
      events.push({ type: WS_EVENTS.ORDER_UPDATED, entityId: target.id, payload: { orderId: target.id } });
      events.push({ type: WS_EVENTS.ORDER_CLOSED, entityId: src.id, payload: { orderId: src.id, status: 'MERGED' } });
      if (src.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: src.table_id, payload: { tableId: src.table_id, status: s1 } });
      if (target.table_id && target.table_id !== src.table_id) events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: target.table_id, payload: { tableId: target.table_id, status: s2 } });
    });
    this.flush(a.storeId, events);
    return loadOrder(this.db, a.storeId, id);
  }
}

import { Body, Controller, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { calculateRefundAmount, WS_EVENTS } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { cashTotals } from '../../common/cash';
import { badRequest, conflict, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { RecipesModule, RecipeStockService } from '../recipes/recipes.module';

class RefundLineDto {
  @IsUUID() orderItemId!: string;
  @IsInt() @Min(1) @Max(999) quantity!: number;
  /** Nasib bahan/porsi. Kosong = ditentukan server dari status dapur (belum diolah: RESTOCK, matang: READY_PORTION, sudah disajikan: WASTE). */
  @IsOptional() @IsIn(['RESTOCK', 'READY_PORTION', 'WASTE']) disposition?: 'RESTOCK' | 'READY_PORTION' | 'WASTE';
}
class CreateRefundDto {
  @IsUUID() id!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RefundLineDto) items!: RefundLineDto[];
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
  /** Wajib untuk refund QRIS: referensi bukti transfer pengembalian dana. */
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
}

const REFUND_SQL = `SELECT id, order_id AS "orderId", method, amount, reason, reference, created_at AS "createdAt" FROM refunds WHERE id=$1`;

@Injectable()
export class RefundsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway, private readonly recipes: RecipeStockService) {}

  async create(a: Actor, orderId: string, dto: CreateRefundDto) {
    await this.db.tx(async (c) => {
      const existing = (await c.query<{ order_id: string }>('SELECT order_id FROM refunds WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (existing) {
        if (existing.order_id !== orderId) throw conflict('ID_CONFLICT', 'ID refund sudah dipakai order lain');
        return; // kirim ulang: idempotent
      }
      // Kunci order: dua refund bersamaan untuk order yang sama diserialkan.
      const o = (await c.query<{ status: string; total: number; subtotal: number; refunded_amount: number }>(
        'SELECT status, total, subtotal, refunded_amount FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [orderId, a.storeId])).rows[0];
      if (!o) throw notFound('Order');
      if (o.status !== 'PAID') throw conflict('ORDER_NOT_PAID', 'Refund hanya untuk order yang sudah dibayar');
      const pay = (await c.query<{ id: string; method: 'CASH' | 'QRIS_STATIC' }>(`SELECT id, method FROM payments WHERE order_id=$1 AND status='VERIFIED'`, [orderId])).rows[0];
      if (!pay) throw conflict('NO_PAYMENT', 'Order tidak memiliki pembayaran terverifikasi');
      if (new Set(dto.items.map((i) => i.orderItemId)).size !== dto.items.length) throw badRequest('VALIDATION_ERROR', 'Item refund duplikat');
      if (pay.method === 'QRIS_STATIC' && (dto.reference ?? '').trim().length < 3) throw badRequest('REFERENCE_REQUIRED', 'Referensi bukti transfer pengembalian QRIS wajib diisi');

      // Sisa qty yang bisa di-refund untuk semua item aktif order.
      const items = (await c.query<{ id: string; unit_price: number; quantity: number; refunded: number; name: string; product_id: string; kstatus: string | null; ready_at: string | null }>(
        `SELECT i.id, i.unit_price, i.quantity, i.product_name AS name, i.product_id,
                (SELECT k.status FROM kitchen_ticket_items k WHERE k.order_item_id=i.id) AS kstatus,
                (SELECT k.status_changed_at::text FROM kitchen_ticket_items k WHERE k.order_item_id=i.id) AS ready_at,
                COALESCE((SELECT SUM(quantity) FROM refund_items ri WHERE ri.order_item_id=i.id),0)::int AS refunded
           FROM order_items i WHERE i.order_id=$1 AND i.status <> 'CANCELLED' FOR UPDATE OF i`, [orderId])).rows;
      const byId = new Map(items.map((i) => [i.id, i]));
      let linesValue = 0;
      const lines: { id: string; quantity: number; value: number; name: string; productId: string; itemQuantity: number; disposition: 'NONE' | 'RESTOCK' | 'READY_PORTION' | 'WASTE'; readyAt: string | null }[] = [];
      for (const l of dto.items) {
        const it = byId.get(l.orderItemId);
        if (!it) throw notFound('Item order');
        if (l.quantity > it.quantity - it.refunded) throw conflict('REFUND_EXCEEDS_QTY', `${it.name}: jumlah refund melebihi sisa (${it.quantity - it.refunded})`);
        const value = it.unit_price * l.quantity;
        linesValue += value;
        // Aturan keamanan pangan: bahan hanya kembali bila belum diolah; makanan yang sudah disajikan tidak dioper ke pelanggan lain.
        const k = it.kstatus;
        const notCooked = k === null || k === 'NEW' || k === 'PREPARING';
        const auto = notCooked ? 'RESTOCK' : k === 'READY' ? 'READY_PORTION' : 'WASTE';
        const disposition = l.disposition ?? auto;
        if (disposition === 'RESTOCK' && !notCooked) throw badRequest('INVALID_DISPOSITION', `${it.name}: sudah diolah, bahan tidak bisa dikembalikan ke stok`);
        if (disposition === 'READY_PORTION' && k !== 'READY') throw badRequest('INVALID_DISPOSITION', `${it.name}: hanya item matang yang belum disajikan yang bisa jadi porsi siap saji`);
        lines.push({ id: it.id, quantity: l.quantity, value, name: it.name, productId: it.product_id, itemQuantity: it.quantity, disposition, readyAt: it.ready_at });
      }
      const requested = new Map(dto.items.map((l) => [l.orderItemId, l.quantity]));
      const remainingAfter = items.reduce((s, i) => s + (i.quantity - i.refunded - (requested.get(i.id) ?? 0)), 0);
      const amount = calculateRefundAmount({ total: o.total, subtotal: o.subtotal, refundedSoFar: o.refunded_amount }, linesValue, remainingAfter === 0);
      if (amount <= 0) throw conflict('NOTHING_TO_REFUND', 'Nilai refund 0');

      const sess = (await c.query<{ id: string }>(`SELECT id FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
      if (pay.method === 'CASH') {
        if (!sess) throw conflict('NO_OPEN_SESSION', 'Buka shift kasir sebelum mengeluarkan uang refund tunai');
        const expected = (await cashTotals(c, sess.id)).expected;
        if (expected < amount) throw conflict('INSUFFICIENT_CASH', 'Saldo kas shift tidak cukup untuk refund tunai ini');
      }
      await c.query(
        `INSERT INTO refunds(id, store_id, order_id, payment_id, method, amount, reason, reference, cash_session_id, created_by, device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [dto.id, a.storeId, orderId, pay.id, pay.method, amount, dto.reason.trim(), dto.reference?.trim() ?? null, sess?.id ?? null, a.id, a.deviceId]);
      for (const l of lines) {
        // Item tanpa tiket dapur (belum dikirim) tidak pernah memotong stok: tidak ada efek.
        const hasStock = l.disposition !== 'NONE' && (await c.query('SELECT 1 FROM item_consumptions WHERE order_item_id=$1 UNION ALL SELECT 1 FROM portion_claims WHERE order_item_id=$1 LIMIT 1', [l.id])).rowCount! > 0;
        let final: 'NONE' | 'RESTOCK' | 'READY_PORTION' | 'WASTE' = 'NONE';
        if (hasStock && l.disposition !== 'NONE') final = await this.recipes.applyRefundDisposition(c, a, { id: l.id, productId: l.productId, itemQuantity: l.itemQuantity, quantity: l.quantity, disposition: l.disposition, readyAt: l.readyAt });
        await c.query('INSERT INTO refund_items(refund_id, order_item_id, quantity, line_value, disposition) VALUES ($1,$2,$3,$4,$5)', [dto.id, l.id, l.quantity, l.value, final]);
      }
      await c.query('UPDATE orders SET refunded_amount = refunded_amount + $2, version = version + 1, updated_at = now() WHERE id=$1', [orderId, amount]);
      await c.query(`INSERT INTO order_events(order_id, event_type, actor_user_id, device_id, payload) VALUES ($1,'REFUND',$2,$3,$4)`,
        [orderId, a.id, a.deviceId, JSON.stringify({ refundId: dto.id, amount, method: pay.method, reason: dto.reason })]);
      await this.audit.log(a, a.storeId, 'order.refunded', 'refund', dto.id, {
        orderId, amount, method: pay.method, reason: dto.reason, reference: dto.reference,
        items: lines.map((l) => ({ orderItemId: l.id, name: l.name, quantity: l.quantity, disposition: l.disposition })),
      }, c);
    });
    this.ws.emit(a.storeId, WS_EVENTS.ORDER_UPDATED, orderId, { orderId });
    return (await this.db.query(REFUND_SQL, [dto.id])).rows[0];
  }
}

@ApiTags('refunds')
@Controller('orders')
export class RefundsController {
  constructor(private readonly svc: RefundsService) {}
  @Post(':id/refunds') @HttpCode(200) @RequirePermissions('order.refund')
  create(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateRefundDto) { return this.svc.create(a, id, dto); }
}

@Module({ imports: [RecipesModule], controllers: [RefundsController], providers: [RefundsService] })
export class RefundsModule {}

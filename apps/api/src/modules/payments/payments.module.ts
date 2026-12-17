import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';
import { PoolClient } from 'pg';
import { calculateChange, PaymentMethod, WS_EVENTS } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor, CurrentActor, hasPerm, RequirePermissions } from '../../common/request-context';
import { cashTotals } from '../../common/cash';
import { syncTableStatus } from '../orders/order.queries';
import { DbService } from '../../db/db.service';

class CreatePaymentDto {
  @IsUUID() id!: string;
  @IsUUID() orderId!: string;
  @IsIn(['CASH', 'QRIS_STATIC']) method!: PaymentMethod;
  @IsOptional() @IsInt() @Min(0) tenderedAmount?: number;
}
class VerifyDto {
  @IsString() @MinLength(3) @MaxLength(100) reference!: string;
}
class RejectDto {
  @IsString() @MinLength(3) @MaxLength(200) reason!: string;
}
class OpenSessionDto {
  @IsInt() @Min(0) openingCash!: number;
}
class CloseSessionDto {
  @IsInt() @Min(0) countedCash!: number;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) reason?: string;
}

interface Pending {
  type: string;
  entityId: string;
  payload: unknown;
}

const PAYMENT_COLS = `id, order_id AS "orderId", method, status, amount, tendered_amount AS "tenderedAmount", change_amount AS "changeAmount", reference, reject_reason AS "rejectReason", created_at AS "createdAt"`;

@Injectable()
export class PaymentsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway) {}

  private flush(storeId: string, events: Pending[]) {
    for (const e of events) this.ws.emit(storeId, e.type, e.entityId, e.payload);
  }

  // ===== Shift kasir =====
  async currentSession(a: Actor) {
    const s = (await this.db.query(
      `SELECT id, opened_at AS "openedAt", opening_cash AS "openingCash", status FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
    if (!s) return null;
    const t = await cashTotals(this.db, s.id);
    return { ...s, cashSales: t.cashSales, cashRefunds: t.cashRefunds, cashExpenses: t.cashExpenses,
      cashPayroll: t.cashPayroll, cashIn: t.cashIn, cashConsignment: t.cashConsignment, cashOut: t.cashOut, expectedCash: t.expected };
  }

  async openSession(a: Actor, dto: OpenSessionDto) {
    const id = await this.db.tx(async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO cash_sessions(store_id, device_id, opened_by, opening_cash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,
        [a.storeId, a.deviceId, a.id, dto.openingCash]);
      if (!r.rows[0]) throw conflict('SESSION_ALREADY_OPEN', 'Anda sudah memiliki shift yang terbuka');
      await this.audit.log(a, a.storeId, 'cash_session.opened', 'cash_session', r.rows[0].id, { openingCash: dto.openingCash }, c);
      return r.rows[0].id;
    });
    void id;
    return this.currentSession(a);
  }

  async closeSession(a: Actor, sessionId: string, dto: CloseSessionDto) {
    return this.db.tx(async (c) => {
      const s = (await c.query<{ opened_by: string; status: string; opening_cash: number }>(
        'SELECT opened_by, status, opening_cash FROM cash_sessions WHERE id=$1 AND store_id=$2 FOR UPDATE', [sessionId, a.storeId])).rows[0];
      if (!s) throw notFound('Shift');
      if (s.status !== 'OPEN') throw conflict('SESSION_CLOSED', 'Shift sudah ditutup');
      if (s.opened_by !== a.id) throw forbidden('Shift hanya dapat ditutup oleh kasir yang membukanya');
      const pending = (await c.query(`SELECT 1 FROM payments WHERE cash_session_id=$1 AND status='PENDING_VERIFICATION'`, [sessionId])).rowCount;
      if (pending) throw conflict('PAYMENT_PENDING', 'Masih ada pembayaran QRIS menunggu verifikasi');
      const reqPending = (await c.query(`SELECT 1 FROM cash_approval_requests WHERE status='PENDING_APPROVAL' AND payload->>'cashSessionId'=$1`, [sessionId])).rowCount;
      if (reqPending) throw conflict('CASH_REQUEST_PENDING', 'Masih ada permintaan cash-in/uang keluar menunggu persetujuan; putuskan dulu sebelum tutup shift');
      const expected = (await cashTotals(c, sessionId)).expected;
      const diff = dto.countedCash - expected;
      if (diff !== 0 && !dto.reason) throw badRequest('DIFFERENCE_REASON_REQUIRED', 'Alasan selisih kas wajib diisi');
      await c.query(
        `UPDATE cash_sessions SET status='CLOSED', closed_by=$2, closed_at=now(), expected_cash=$3, counted_cash=$4, difference=$5, difference_reason=$6 WHERE id=$1`,
        [sessionId, a.id, expected, dto.countedCash, diff, dto.reason ?? null]);
      await this.audit.log(a, a.storeId, 'cash_session.closed', 'cash_session', sessionId, { expected, counted: dto.countedCash, difference: diff, reason: dto.reason }, c);
      return { id: sessionId, expectedCash: expected, countedCash: dto.countedCash, difference: diff };
    });
  }

  // ===== Pembayaran =====
  private async closeOrder(c: PoolClient, a: Actor, orderId: string, tableId: string | null, events: Pending[]) {
    await c.query(`UPDATE orders SET status='PAID', closed_at=now(), version=version+1, updated_at=now() WHERE id=$1`, [orderId]);
    if (tableId) {
      const status = await syncTableStatus(c, tableId); // EMPTY hanya bila tidak ada tagihan lain (split bill) di meja itu
      events.push({ type: WS_EVENTS.TABLE_STATUS_CHANGED, entityId: tableId, payload: { tableId, status } });
    }
    // Item yang sudah selesai disajikan tidak ditarik; item belum selesai di dapur dibiarkan (kitchen tetap melihat).
    await c.query(`INSERT INTO order_events(order_id, event_type, actor_user_id, device_id, payload) VALUES ($1,'PAID',$2,$3,'{}')`, [orderId, a.id, a.deviceId]);
    events.push({ type: WS_EVENTS.ORDER_CLOSED, entityId: orderId, payload: { orderId, status: 'PAID' } });
  }

  async create(a: Actor, dto: CreatePaymentDto) {
    // Izin dicek sebelum menyentuh data apa pun (tidak membedakan 404/403 bagi yang tak berwenang).
    if (!hasPerm(a, dto.method === 'CASH' ? 'payment.cash' : 'payment.qris.verify')) throw forbidden();
    const events: Pending[] = [];
    const out = await this.db.tx(async (c) => {
      const existing = (await c.query<{ order_id: string }>('SELECT order_id FROM payments WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (existing) {
        if (existing.order_id !== dto.orderId) throw conflict('ID_CONFLICT', 'ID pembayaran sudah dipakai order lain');
        return (await c.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE id=$1`, [dto.id])).rows[0]; // retry idempotent
      }
      const o = (await c.query<{ status: string; total: number; table_id: string | null }>(
        'SELECT status, total, table_id FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [dto.orderId, a.storeId])).rows[0];
      if (!o) throw notFound('Order');
      if (o.status !== 'WAITING_PAYMENT') throw conflict('ORDER_NOT_WAITING', 'Order belum siap dibayar (lakukan checkout) atau sudah selesai');
      if (dto.method === 'CASH') {
        if (!hasPerm(a, 'payment.cash')) throw forbidden();
        const sess = (await c.query<{ id: string }>(`SELECT id FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
        if (!sess) throw conflict('NO_OPEN_SESSION', 'Buka shift kasir sebelum menerima pembayaran tunai');
        if (dto.tenderedAmount === undefined) throw badRequest('TENDERED_REQUIRED', 'Jumlah uang diterima wajib diisi');
        let change: number;
        try {
          change = calculateChange(o.total, dto.tenderedAmount);
        } catch {
          throw badRequest('INSUFFICIENT_PAYMENT', 'Uang diterima kurang dari total tagihan');
        }
        await c.query(
          `INSERT INTO payments(id, store_id, order_id, cash_session_id, method, status, amount, tendered_amount, change_amount, created_by, verified_by, verified_at, device_id)
           VALUES ($1,$2,$3,$4,'CASH','VERIFIED',$5,$6,$7,$8,$8,now(),$9)`,
          [dto.id, a.storeId, dto.orderId, sess.id, o.total, dto.tenderedAmount, change, a.id, a.deviceId]);
        await this.closeOrder(c, a, dto.orderId, o.table_id, events);
        await this.audit.log(a, a.storeId, 'payment.cash_received', 'payment', dto.id, { orderId: dto.orderId, amount: o.total, tendered: dto.tenderedAmount, change }, c);
        events.push({ type: WS_EVENTS.PAYMENT_VERIFIED, entityId: dto.id, payload: { paymentId: dto.id, orderId: dto.orderId, method: 'CASH' } });
      } else {
        if (!hasPerm(a, 'payment.qris.verify')) throw forbidden();
        const sess = (await c.query<{ id: string }>(`SELECT id FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
        await c.query(
          `INSERT INTO payments(id, store_id, order_id, cash_session_id, method, status, amount, created_by, device_id)
           VALUES ($1,$2,$3,$4,'QRIS_STATIC','PENDING_VERIFICATION',$5,$6,$7)`,
          [dto.id, a.storeId, dto.orderId, sess?.id ?? null, o.total, a.id, a.deviceId]);
        await this.audit.log(a, a.storeId, 'payment.qris_pending', 'payment', dto.id, { orderId: dto.orderId, amount: o.total }, c);
      }
      return (await c.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE id=$1`, [dto.id])).rows[0];
    });
    this.flush(a.storeId, events);
    return out;
  }

  /** Kasir memastikan dana QRIS sudah masuk (mutasi/notifikasi merchant) lalu memasukkan referensi transaksi. */
  async verify(a: Actor, id: string, dto: VerifyDto) {
    const events: Pending[] = [];
    await this.db.tx(async (c) => {
      const p = (await c.query<{ status: string; order_id: string; method: string; amount: number }>(
        'SELECT status, order_id, method, amount FROM payments WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!p) throw notFound('Pembayaran');
      if (p.status === 'VERIFIED') return;
      if (p.status !== 'PENDING_VERIFICATION') throw conflict('PAYMENT_NOT_PENDING', 'Pembayaran tidak menunggu verifikasi');
      const o = (await c.query<{ status: string; table_id: string | null; total: number }>('SELECT status, table_id, total FROM orders WHERE id=$1 FOR UPDATE', [p.order_id])).rows[0];
      if (o.status !== 'WAITING_PAYMENT' || o.total !== p.amount) throw conflict('ORDER_CHANGED', 'Order berubah sejak pembayaran dibuat');
      await c.query(`UPDATE payments SET status='VERIFIED', reference=$2, verified_by=$3, verified_at=now() WHERE id=$1`, [id, dto.reference, a.id]);
      await this.closeOrder(c, a, p.order_id, o.table_id, events);
      await this.audit.log(a, a.storeId, 'payment.qris_verified', 'payment', id, { orderId: p.order_id, amount: p.amount, reference: dto.reference }, c);
      events.push({ type: WS_EVENTS.PAYMENT_VERIFIED, entityId: id, payload: { paymentId: id, orderId: p.order_id, method: p.method } });
    });
    this.flush(a.storeId, events);
    return (await this.db.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE id=$1`, [id])).rows[0];
  }

  async reject(a: Actor, id: string, dto: RejectDto) {
    await this.db.tx(async (c) => {
      const p = (await c.query<{ status: string }>('SELECT status FROM payments WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!p) throw notFound('Pembayaran');
      if (p.status === 'REJECTED') return;
      if (p.status !== 'PENDING_VERIFICATION') throw conflict('PAYMENT_NOT_PENDING', 'Pembayaran tidak menunggu verifikasi');
      await c.query(`UPDATE payments SET status='REJECTED', reject_reason=$2 WHERE id=$1`, [id, dto.reason]);
      await this.audit.log(a, a.storeId, 'payment.qris_rejected', 'payment', id, { reason: dto.reason }, c);
    });
    return (await this.db.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE id=$1`, [id])).rows[0];
  }

  async get(a: Actor, id: string) {
    const p = (await this.db.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE id=$1 AND store_id=$2`, [id, a.storeId])).rows[0];
    if (!p) throw notFound('Pembayaran');
    return p;
  }
}

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(private readonly svc: PaymentsService) {}

  @Get('cash-sessions/current') @RequirePermissions('cash_session.manage')
  current(@CurrentActor() a: Actor) { return this.svc.currentSession(a); }
  @Post('cash-sessions/open') @HttpCode(200) @RequirePermissions('cash_session.manage')
  open(@CurrentActor() a: Actor, @Body() dto: OpenSessionDto) { return this.svc.openSession(a, dto); }
  @Post('cash-sessions/:id/close') @HttpCode(200) @RequirePermissions('cash_session.manage')
  close(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseSessionDto) { return this.svc.closeSession(a, id, dto); }

  @Post('payments') @HttpCode(200)
  create(@CurrentActor() a: Actor, @Body() dto: CreatePaymentDto) { return this.svc.create(a, dto); }
  @Get('payments/:id')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.get(a, id); }
  @Post('payments/:id/verify') @HttpCode(200) @RequirePermissions('payment.qris.verify')
  verify(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyDto) { return this.svc.verify(a, id, dto); }
  @Post('payments/:id/reject') @HttpCode(200) @RequirePermissions('payment.qris.verify')
  reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto) { return this.svc.reject(a, id, dto); }
}

@Module({ controllers: [PaymentsController], providers: [PaymentsService] })
export class PaymentsModule {}

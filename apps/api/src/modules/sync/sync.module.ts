import { Body, Controller, HttpCode, HttpException, Injectable, Module, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsISO8601, IsObject, IsUUID, Max, Min, validate, ValidateNested } from 'class-validator';
import { SYNC_OP_TYPES, SyncOpType, SyncResult } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { Actor, CurrentActor, hasPerm, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { loadOrder } from '../orders/order.queries';
import { NewItemDto, OpenOrderDto, OrdersModule, OrdersService, PatchItemDto } from '../orders/orders.module';

class OpDto {
  @IsUUID() operationId!: string;
  @IsIn(SYNC_OP_TYPES as unknown as string[]) type!: SyncOpType;
  @IsUUID() entityId!: string;
  @IsObject() payload!: Record<string, unknown>;
  @IsISO8601() createdAtDevice!: string;
}
class PushDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OpDto) operations!: OpDto[];
}

// ----- payload per tipe -----
class SyncItem extends NewItemDto {
  @IsInt() @Min(0) @Max(100000000) seenPrice!: number;
}
class OpenPayload extends OpenOrderDto {}
class AddPayload {
  @IsUUID() orderId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => SyncItem) items!: SyncItem[];
}
class UpdatePayload extends PatchItemDto {
  @IsUUID() orderId!: string;
  @IsUUID() itemId!: string;
}
class CancelPayload {
  @IsUUID() orderId!: string;
  @IsUUID() itemId!: string;
}

const CONSTRAINT_CODES = /^23/;

@Injectable()
export class SyncService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly orders: OrdersService) {}

  private async parse<T extends object>(cls: new () => T, payload: unknown): Promise<T | string> {
    const inst = plainToInstance(cls, payload);
    const errs = await validate(inst, { whitelist: true, forbidNonWhitelisted: true });
    return errs.length ? errs.flatMap((e) => Object.values(e.constraints ?? { x: `${e.property} tidak valid` })).join('; ') : inst;
  }

  /** Terapkan satu operasi lewat service domain yang sama dengan jalur online (aturan bisnis tidak diduplikasi). */
  private async apply(a: Actor, op: OpDto): Promise<string> {
    const meta = { createdAtDevice: op.createdAtDevice, offline: true };
    switch (op.type) {
      case 'ORDER_OPEN': {
        if (!hasPerm(a, 'order.create')) throw new HttpException({ code: 'FORBIDDEN', message: 'Tidak punya izin membuat order' }, 403);
        const p = await this.parse(OpenPayload, op.payload);
        if (typeof p === 'string') throw new HttpException({ code: 'VALIDATION_ERROR', message: p }, 400);
        if (p.id !== op.entityId) throw new HttpException({ code: 'VALIDATION_ERROR', message: 'entityId tidak sama dengan id order' }, 400);
        await this.orders.open(a, p, meta);
        return p.id;
      }
      case 'ITEM_ADD': {
        const p = await this.parse(AddPayload, op.payload);
        if (typeof p === 'string') throw new HttpException({ code: 'VALIDATION_ERROR', message: p }, 400);
        const seenPrices = Object.fromEntries(p.items.map((i) => [i.id, i.seenPrice]));
        const items = p.items.map(({ seenPrice: _s, ...rest }) => rest as NewItemDto);
        await this.orders.addItems(a, p.orderId, { items }, { seenPrices, offline: true });
        return p.orderId;
      }
      case 'ITEM_UPDATE': {
        const p = await this.parse(UpdatePayload, op.payload);
        if (typeof p === 'string') throw new HttpException({ code: 'VALIDATION_ERROR', message: p }, 400);
        await this.orders.patchItem(a, p.orderId, p.itemId, { quantity: p.quantity, note: p.note });
        return p.orderId;
      }
      case 'ITEM_CANCEL_DRAFT': {
        const p = await this.parse(CancelPayload, op.payload);
        if (typeof p === 'string') throw new HttpException({ code: 'VALIDATION_ERROR', message: p }, 400);
        await this.orders.cancelItem(a, p.orderId, p.itemId, 'Dihapus sebelum dikirim (offline)', { draftOnly: true });
        return p.orderId;
      }
    }
  }

  private classify(e: unknown): Pick<SyncResult, 'status' | 'code' | 'message' | 'details'> {
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const body = e.getResponse() as { code?: string; message?: string | string[]; details?: unknown[] };
      const code = typeof body === 'object' && body.code ? body.code : 'HTTP_ERROR';
      const message = typeof body === 'object' ? (Array.isArray(body.message) ? body.message.join('; ') : String(body.message ?? e.message)) : String(body);
      return { status: status === 409 ? 'CONFLICT' : 'REJECTED', code, message, details: typeof body === 'object' ? body.details : undefined };
    }
    const pg = (e as { code?: string })?.code;
    if (pg && CONSTRAINT_CODES.test(pg)) return { status: 'CONFLICT', code: 'CONFLICT', message: 'Data bentrok dengan kondisi server' };
    return { status: 'RETRY', code: 'INTERNAL_ERROR', message: 'Kesalahan sementara di server' };
  }

  async push(a: Actor, ops: OpDto[]) {
    const results: SyncResult[] = [];
    const failedOrders = new Set<string>();
    const touched = new Map<string, boolean>(); // orderId -> semua operasi di batch ini sukses
    let abort = false;

    for (const op of ops) {
      const orderKey = String((op.payload as { orderId?: string }).orderId ?? op.entityId);
      if (abort) { results.push({ operationId: op.operationId, status: 'RETRY', code: 'ABORTED', message: 'Dibatalkan karena kesalahan sementara sebelumnya' }); continue; }
      if (failedOrders.has(orderKey)) {
        results.push({ operationId: op.operationId, status: 'BLOCKED', code: 'DEPENDENCY_FAILED', message: 'Menunggu operasi sebelumnya untuk order ini diselesaikan' });
        continue;
      }
      const seen = (await this.db.query('SELECT 1 FROM sync_operations WHERE operation_id=$1 AND store_id=$2', [op.operationId, a.storeId])).rowCount;
      if (seen) {
        results.push({ operationId: op.operationId, status: 'DUPLICATE' });
        if (!touched.has(orderKey)) touched.set(orderKey, true);
        continue;
      }
      try {
        const orderId = await this.apply(a, op);
        // Dicatat setelah efeknya; efek bersifat idempoten (ID dari client) sehingga aman bila proses mati di antaranya.
        await this.db.query(
          `INSERT INTO sync_operations(operation_id, store_id, device_id, user_id, op_type, entity_id, created_at_device) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
          [op.operationId, a.storeId, a.deviceId, a.id, op.type, op.entityId, op.createdAtDevice]);
        results.push({ operationId: op.operationId, status: 'APPLIED' });
        if (!touched.has(orderKey)) touched.set(orderKey, true);
        void orderId;
      } catch (e) {
        const c = this.classify(e);
        results.push({ operationId: op.operationId, ...c });
        touched.set(orderKey, false);
        if (c.status === 'RETRY') abort = true;
        else failedOrders.add(orderKey);
        await this.audit.log(a, a.storeId, 'sync.operation_failed', 'sync_operation', op.operationId, { type: op.type, status: c.status, code: c.code, entityId: op.entityId }).catch(() => undefined);
      }
    }
    const orders: Record<string, unknown> = {};
    for (const [orderId, ok] of touched) {
      if (!ok) continue;
      const o = await loadOrder(this.db, a.storeId, orderId);
      if (o) orders[orderId] = o;
    }
    return { results, orders };
  }
}

@ApiTags('sync')
@Controller('sync')
export class SyncController {
  constructor(private readonly svc: SyncService) {}
  @Post('push') @HttpCode(200) @RequirePermissions('order.update')
  push(@CurrentActor() a: Actor, @Body() dto: PushDto) { return this.svc.push(a, dto.operations); }
}

@Module({ imports: [OrdersModule], controllers: [SyncController], providers: [SyncService] })
export class SyncModule {}

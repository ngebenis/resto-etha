import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PoolClient } from 'pg';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { applyMovement, toBase } from './stock';

const Q3 = { maxDecimalPlaces: 3, allowNaN: false, allowInfinity: false } as const;

class SupplierDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
class PatchSupplierDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class PoItemDto {
  @IsUUID() ingredientId!: string;
  @IsString() @MaxLength(20) unitCode!: string;
  @Type(() => Number) @IsNumber(Q3) @Min(0.001) quantity!: number;
  /** Rupiah bulat per satuan pembelian. */
  @Type(() => Number) @IsInt() @Min(0) unitPrice!: number;
}
class CreatePoDto {
  @IsUUID() id!: string;
  @IsUUID() supplierId!: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PoItemDto) items!: PoItemDto[];
}
class PatchPoDto {
  @IsOptional() @IsUUID() supplierId?: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PoItemDto) items?: PoItemDto[];
}
class CancelDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class ReceiveLineDto {
  @IsUUID() poItemId!: string;
  /** Dalam satuan pembelian pada PO. */
  @Type(() => Number) @IsNumber(Q3) @Min(0.001) quantity!: number;
}
class ReceiveDto {
  @IsUUID() id!: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) items!: ReceiveLineDto[];
}

const SUP_SQL = `SELECT id, name, phone, note, is_active AS "isActive" FROM suppliers`;

@Injectable()
export class PurchasingService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async get(a: Actor, id: string) {
    const po = (await this.db.query(
      `SELECT p.id, p.po_no AS "poNo", p.status, p.note, p.cancel_reason AS "cancelReason", p.supplier_id AS "supplierId", s.name AS "supplierName",
              p.created_at AS "createdAt", p.submitted_at AS "submittedAt", u.full_name AS "createdByName"
         FROM purchase_orders p JOIN suppliers s ON s.id=p.supplier_id JOIN users u ON u.id=p.created_by WHERE p.id=$1 AND p.store_id=$2`, [id, a.storeId])).rows[0];
    if (!po) throw notFound('Purchase order');
    const items = (await this.db.query(
      `SELECT i.id, i.ingredient_id AS "ingredientId", g.name AS "ingredientName", i.unit_code AS "unitCode", i.factor_to_base AS "factorToBase", i.quantity,
              i.unit_price AS "unitPrice", i.received_quantity AS "receivedQuantity", round(i.quantity * i.unit_price) AS subtotal
         FROM purchase_order_items i JOIN ingredients g ON g.id=i.ingredient_id WHERE i.po_id=$1 ORDER BY g.name, i.unit_code`, [id])).rows as { subtotal: number }[];
    const receipts = (await this.db.query(
      `SELECT r.id, r.note, r.received_at AS "receivedAt", u.full_name AS "byName" FROM goods_receipts r JOIN users u ON u.id=r.received_by WHERE r.po_id=$1 ORDER BY r.received_at`, [id])).rows;
    return { ...po, items, total: items.reduce((s, i) => s + i.subtotal, 0), receipts };
  }

  private async prepItems(c: PoolClient, a: Actor, items: PoItemDto[]) {
    if (new Set(items.map((i) => `${i.ingredientId}|${i.unitCode}`)).size !== items.length) throw badRequest('VALIDATION_ERROR', 'Bahan dan satuan yang sama muncul dua kali');
    const out: { ing: string; unit: string; factor: number; qty: number; price: number }[] = [];
    for (const i of items) {
      const ing = (await c.query<{ is_active: boolean }>('SELECT is_active FROM ingredients WHERE id=$1 AND store_id=$2', [i.ingredientId, a.storeId])).rows[0];
      if (!ing) throw notFound('Bahan');
      if (!ing.is_active) throw conflict('INGREDIENT_INACTIVE', 'Bahan nonaktif tidak bisa dibeli');
      const { factor, unit } = await toBase(c, a.storeId, i.ingredientId, i.unitCode, 1); // memvalidasi konversi eksplisit
      out.push({ ing: i.ingredientId, unit, factor, qty: i.quantity, price: i.unitPrice });
    }
    return out;
  }
  private async checkSupplier(c: PoolClient, a: Actor, id: string) {
    const s = (await c.query<{ is_active: boolean }>('SELECT is_active FROM suppliers WHERE id=$1 AND store_id=$2', [id, a.storeId])).rows[0];
    if (!s) throw notFound('Supplier');
    if (!s.is_active) throw conflict('SUPPLIER_INACTIVE', 'Supplier nonaktif');
  }
  private async insertItems(c: PoolClient, poId: string, rows: Awaited<ReturnType<PurchasingService['prepItems']>>) {
    for (const r of rows) {
      await c.query('INSERT INTO purchase_order_items(po_id, ingredient_id, unit_code, factor_to_base, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6)', [poId, r.ing, r.unit, r.factor, r.qty, r.price]);
    }
  }

  async create(a: Actor, dto: CreatePoDto) {
    await this.db.tx(async (c) => {
      const existing = (await c.query('SELECT 1 FROM purchase_orders WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (existing) return; // kirim ulang
      await this.checkSupplier(c, a, dto.supplierId);
      const rows = await this.prepItems(c, a, dto.items);
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`po:${a.storeId}`]);
      const n = (await c.query<{ n: number }>(`SELECT COUNT(*)::int + 1 AS n FROM purchase_orders WHERE store_id=$1 AND created_at::date = now()::date`, [a.storeId])).rows[0].n;
      const poNo = (await c.query<{ s: string }>(`SELECT 'PO-' || to_char(now(), 'YYMMDD') || '-' || lpad($1::text, 3, '0') AS s`, [n])).rows[0].s;
      await c.query('INSERT INTO purchase_orders(id, store_id, po_no, supplier_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [dto.id, a.storeId, poNo, dto.supplierId, dto.note ?? null, a.id]);
      await this.insertItems(c, dto.id, rows);
      await this.audit.log(a, a.storeId, 'purchasing.po_created', 'purchase_order', dto.id, { poNo, items: rows.length }, c);
    });
    return this.get(a, dto.id);
  }

  private async lock(c: PoolClient, a: Actor, id: string) {
    const po = (await c.query<{ status: string }>('SELECT status FROM purchase_orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!po) throw notFound('Purchase order');
    return po;
  }

  async patch(a: Actor, id: string, dto: PatchPoDto) {
    await this.db.tx(async (c) => {
      const po = await this.lock(c, a, id);
      if (po.status !== 'DRAFT') throw conflict('PO_NOT_DRAFT', 'Hanya PO berstatus DRAFT yang bisa diubah');
      if (dto.supplierId) await this.checkSupplier(c, a, dto.supplierId);
      await c.query('UPDATE purchase_orders SET supplier_id=COALESCE($2,supplier_id), note=COALESCE($3,note) WHERE id=$1', [id, dto.supplierId ?? null, dto.note ?? null]);
      if (dto.items) {
        const rows = await this.prepItems(c, a, dto.items);
        await c.query('DELETE FROM purchase_order_items WHERE po_id=$1', [id]);
        await this.insertItems(c, id, rows);
      }
      await this.audit.log(a, a.storeId, 'purchasing.po_updated', 'purchase_order', id, { items: dto.items?.length, supplierId: dto.supplierId }, c);
    });
    return this.get(a, id);
  }

  async submit(a: Actor, id: string) {
    await this.db.tx(async (c) => {
      const po = await this.lock(c, a, id);
      if (po.status === 'SUBMITTED') return; // idempotent
      if (po.status !== 'DRAFT') throw conflict('PO_NOT_DRAFT', 'Hanya PO DRAFT yang bisa diajukan');
      const n = (await c.query<{ n: number }>('SELECT COUNT(*)::int n FROM purchase_order_items WHERE po_id=$1', [id])).rows[0].n;
      if (!n) throw badRequest('PO_EMPTY', 'PO belum punya item');
      await c.query(`UPDATE purchase_orders SET status='SUBMITTED', submitted_at=now() WHERE id=$1`, [id]);
      await this.audit.log(a, a.storeId, 'purchasing.po_submitted', 'purchase_order', id, {}, c);
    });
    return this.get(a, id);
  }

  async cancel(a: Actor, id: string, dto: CancelDto) {
    await this.db.tx(async (c) => {
      const po = await this.lock(c, a, id);
      if (po.status === 'CANCELLED') return;
      if (po.status !== 'DRAFT' && po.status !== 'SUBMITTED') throw conflict('PO_HAS_RECEIPTS', 'PO yang sudah menerima barang tidak bisa dibatalkan; stok sudah bertambah');
      await c.query(`UPDATE purchase_orders SET status='CANCELLED', cancel_reason=$2 WHERE id=$1`, [id, dto.reason.trim()]);
      await this.audit.log(a, a.storeId, 'purchasing.po_cancelled', 'purchase_order', id, { reason: dto.reason, from: po.status }, c);
    });
    return this.get(a, id);
  }

  /** Penerimaan barang (parsial/penuh). Tiap baris menghasilkan stock movement RECEIPT bertarif biaya per satuan dasar. */
  async receive(a: Actor, id: string, dto: ReceiveDto) {
    await this.db.tx(async (c) => {
      const prev = (await c.query<{ po_id: string }>('SELECT po_id FROM goods_receipts WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) {
        if (prev.po_id !== id) throw conflict('ID_CONFLICT', 'ID penerimaan sudah dipakai PO lain');
        return; // kirim ulang: idempotent
      }
      const po = await this.lock(c, a, id);
      if (po.status !== 'SUBMITTED' && po.status !== 'PARTIALLY_RECEIVED') throw conflict('PO_NOT_RECEIVABLE', 'PO harus berstatus SUBMITTED atau PARTIALLY_RECEIVED');
      if (new Set(dto.items.map((i) => i.poItemId)).size !== dto.items.length) throw badRequest('VALIDATION_ERROR', 'Item penerimaan duplikat');
      await c.query('INSERT INTO goods_receipts(id, store_id, po_id, note, received_by) VALUES ($1,$2,$3,$4,$5)', [dto.id, a.storeId, id, dto.note ?? null, a.id]);
      for (const l of dto.items) {
        const it = (await c.query<{ ingredient_id: string; factor_to_base: number; quantity: number; received_quantity: number; unit_price: number; name: string }>(
          `SELECT i.ingredient_id, i.factor_to_base, i.quantity, i.received_quantity, i.unit_price, g.name FROM purchase_order_items i JOIN ingredients g ON g.id=i.ingredient_id
            WHERE i.id=$1 AND i.po_id=$2 FOR UPDATE OF i`, [l.poItemId, id])).rows[0];
        if (!it) throw notFound('Item PO');
        const remaining = (await c.query<{ r: number }>('SELECT round($1::numeric - $2::numeric, 3) AS r', [it.quantity, it.received_quantity])).rows[0].r;
        if (l.quantity > remaining) throw conflict('RECEIVE_EXCEEDS_ORDER', `${it.name}: penerimaan melebihi sisa pesanan (${remaining})`);
        const q = (await c.query<{ base: number; cost: number }>('SELECT round($1::numeric * $2::numeric, 3) AS base, round($3::numeric / $2::numeric, 4) AS cost', [l.quantity, it.factor_to_base, it.unit_price])).rows[0];
        if (q.base <= 0) throw badRequest('QUANTITY_TOO_SMALL', 'Jumlah terlalu kecil');
        const mv = await applyMovement(c, { storeId: a.storeId, ingredientId: it.ingredient_id, kind: 'RECEIPT', delta: q.base, unitCost: q.cost, refType: 'GOODS_RECEIPT', refId: dto.id, by: a.id });
        await c.query('INSERT INTO goods_receipt_items(receipt_id, po_item_id, quantity, quantity_base, movement_id) VALUES ($1,$2,$3,$4,$5)', [dto.id, l.poItemId, l.quantity, q.base, mv.id]);
        await c.query('UPDATE purchase_order_items SET received_quantity = received_quantity + $2 WHERE id=$1', [l.poItemId, l.quantity]);
      }
      const open = (await c.query<{ n: number }>('SELECT COUNT(*)::int n FROM purchase_order_items WHERE po_id=$1 AND received_quantity < quantity', [id])).rows[0].n;
      await c.query('UPDATE purchase_orders SET status=$2 WHERE id=$1', [id, open === 0 ? 'RECEIVED' : 'PARTIALLY_RECEIVED']);
      await this.audit.log(a, a.storeId, 'purchasing.goods_received', 'purchase_order', id, { receiptId: dto.id, lines: dto.items.length, complete: open === 0 }, c);
    });
    return this.get(a, id);
  }
}

@Controller()
export class PurchasingController {
  constructor(private readonly svc: PurchasingService, private readonly db: DbService, private readonly audit: AuditService) {}

  @Get('suppliers') @RequirePermissions('inventory.view')
  async suppliers(@CurrentActor() a: Actor) { return (await this.db.query(`${SUP_SQL} WHERE store_id=$1 ORDER BY name`, [a.storeId])).rows; }

  @Post('suppliers') @HttpCode(200) @RequirePermissions('inventory.manage')
  async createSupplier(@CurrentActor() a: Actor, @Body() dto: SupplierDto) {
    try {
      return await this.db.tx(async (c) => {
        const id = (await c.query<{ id: string }>('INSERT INTO suppliers(store_id,name,phone,note) VALUES ($1,$2,$3,$4) RETURNING id', [a.storeId, dto.name.trim(), dto.phone ?? null, dto.note ?? null])).rows[0].id;
        await this.audit.log(a, a.storeId, 'purchasing.supplier_created', 'supplier', id, { name: dto.name }, c);
        return (await c.query(`${SUP_SQL} WHERE id=$1`, [id])).rows[0];
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('SUPPLIER_EXISTS', 'Nama supplier sudah ada');
      throw e;
    }
  }

  @Patch('suppliers/:id') @RequirePermissions('inventory.manage')
  async patchSupplier(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchSupplierDto) {
    return this.db.tx(async (c) => {
      const r = await c.query(`UPDATE suppliers SET name=COALESCE($3,name), phone=COALESCE($4,phone), note=COALESCE($5,note), is_active=COALESCE($6,is_active) WHERE id=$1 AND store_id=$2 RETURNING id`,
        [id, a.storeId, dto.name?.trim() ?? null, dto.phone ?? null, dto.note ?? null, dto.isActive ?? null]);
      if (!r.rows[0]) throw notFound('Supplier');
      await this.audit.log(a, a.storeId, 'purchasing.supplier_updated', 'supplier', id, { ...dto }, c);
      return (await c.query(`${SUP_SQL} WHERE id=$1`, [id])).rows[0];
    });
  }

  @Get('purchasing/orders') @RequirePermissions('inventory.view')
  async list(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('limit') limit?: string) {
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    return (await this.db.query(
      `SELECT p.id, p.po_no AS "poNo", p.status, s.name AS "supplierName", p.created_at AS "createdAt",
              COALESCE((SELECT SUM(round(i.quantity*i.unit_price)) FROM purchase_order_items i WHERE i.po_id=p.id),0) AS total
         FROM purchase_orders p JOIN suppliers s ON s.id=p.supplier_id WHERE p.store_id=$1 AND ($2::text IS NULL OR p.status=$2) ORDER BY p.created_at DESC LIMIT $3`, [a.storeId, status ?? null, lim])).rows;
  }
  @Get('purchasing/orders/:id') @RequirePermissions('inventory.view')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.get(a, id); }
  @Post('purchasing/orders') @HttpCode(200) @RequirePermissions('inventory.manage')
  create(@CurrentActor() a: Actor, @Body() dto: CreatePoDto) { return this.svc.create(a, dto); }
  @Patch('purchasing/orders/:id') @RequirePermissions('inventory.manage')
  patch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchPoDto) { return this.svc.patch(a, id, dto); }
  @Post('purchasing/orders/:id/submit') @HttpCode(200) @RequirePermissions('inventory.manage')
  submit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.submit(a, id); }
  @Post('purchasing/orders/:id/cancel') @HttpCode(200) @RequirePermissions('inventory.manage')
  cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto) { return this.svc.cancel(a, id, dto); }
  @Post('purchasing/orders/:id/receive') @HttpCode(200) @RequirePermissions('inventory.manage')
  receive(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReceiveDto) { return this.svc.receive(a, id, dto); }
}

@Module({ controllers: [PurchasingController], providers: [PurchasingService] })
export class PurchasingModule {}

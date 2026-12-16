import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuditService } from '../../common/audit.service';
import { isValidDate } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

export const NON_CASH_KINDS = ['EMPLOYEE_MEAL', 'FREE_CHARGE', 'FOOD_WASTE'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class CreateDto {
  @IsUUID() id!: string;
  @IsIn(NON_CASH_KINDS as unknown as string[]) kind!: (typeof NON_CASH_KINDS)[number];
  @IsString() @MinLength(3) @MaxLength(200) description!: string;
  /** Nilai Rupiah. Bila productId diisi dan amount tidak, server memakai harga jual produk x jumlah (snapshot). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000) amount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) quantity?: number;
  @IsOptional() @IsUUID() productId?: string;
  /** YYYY-MM-DD; default hari ini; tidak boleh di masa depan. */
  @IsOptional() @Matches(DATE) date?: string;
}
class VoidDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class ListQuery {
  @IsOptional() @Matches(DATE) from?: string;
  @IsOptional() @Matches(DATE) to?: string;
}

const SQL = `
  SELECT n.id, n.cost_date::text AS "date", n.kind, n.description, n.quantity, n.amount, n.basis, n.product_id AS "productId", p.name AS "productName",
         n.status, n.void_reason AS "voidReason", n.created_at AS "createdAt", u.full_name AS "createdByName"
    FROM non_cash_costs n JOIN users u ON u.id=n.created_by LEFT JOIN products p ON p.id=n.product_id`;

@Injectable()
export class NonCashService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async list(a: Actor, q: ListQuery) {
    for (const d of [q.from, q.to]) if (d && !isValidDate(d)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
    return (await this.db.query(
      `${SQL} WHERE n.store_id=$1 AND ($2::date IS NULL OR n.cost_date>=$2) AND ($3::date IS NULL OR n.cost_date<=$3) ORDER BY n.cost_date DESC, n.created_at DESC LIMIT 300`,
      [a.storeId, q.from ?? null, q.to ?? null])).rows;
  }

  async create(a: Actor, dto: CreateDto) {
    await this.db.tx(async (c) => {
      if ((await c.query('SELECT 1 FROM non_cash_costs WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rowCount) return; // kirim ulang
      const today = (await c.query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM stores WHERE id=$1`, [a.storeId])).rows[0].d;
      const date = dto.date ?? today;
      if (!isValidDate(date)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
      if (date > today) throw badRequest('DATE_IN_FUTURE', 'Tanggal tidak boleh di masa depan');
      let amount = dto.amount; let basis: 'SELLING_PRICE' | 'MANUAL' = 'MANUAL';
      if (dto.productId) {
        const p = (await c.query<{ price: number }>('SELECT price FROM products WHERE id=$1 AND store_id=$2', [dto.productId, a.storeId])).rows[0];
        if (!p) throw notFound('Produk');
        if (amount === undefined) { amount = p.price * (dto.quantity ?? 1); basis = 'SELLING_PRICE'; }
      }
      if (amount === undefined || amount <= 0) throw badRequest('AMOUNT_REQUIRED', 'Nilai Rupiah wajib diisi (atau pilih produk untuk memakai harga jual)');
      if (amount === 0) throw conflict('ZERO_AMOUNT', 'Nilai nol tidak dicatat');
      await c.query(
        `INSERT INTO non_cash_costs(id, store_id, cost_date, kind, description, quantity, amount, basis, product_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [dto.id, a.storeId, date, dto.kind, dto.description.trim(), dto.quantity ?? null, amount, basis, dto.productId ?? null, a.id]);
      await this.audit.log(a, a.storeId, 'non_cash_cost.created', 'non_cash_cost', dto.id, { kind: dto.kind, amount, basis, quantity: dto.quantity, date }, c);
    });
    return (await this.db.query(`${SQL} WHERE n.id=$1 AND n.store_id=$2`, [dto.id, a.storeId])).rows[0];
  }

  async voidIt(a: Actor, id: string, dto: VoidDto) {
    await this.db.tx(async (c) => {
      const r = (await c.query<{ status: string; amount: number }>('SELECT status, amount FROM non_cash_costs WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!r) throw notFound('Catatan biaya');
      if (r.status === 'VOIDED') return;
      await c.query(`UPDATE non_cash_costs SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      await this.audit.log(a, a.storeId, 'non_cash_cost.voided', 'non_cash_cost', id, { reason: dto.reason, amount: r.amount }, c);
    });
    return (await this.db.query(`${SQL} WHERE n.id=$1 AND n.store_id=$2`, [id, a.storeId])).rows[0];
  }
}

@ApiTags('expenses')
@Controller('non-cash-costs')
export class NonCashController {
  constructor(private readonly svc: NonCashService) {}
  @Get() @RequirePermissions('expense.create')
  list(@CurrentActor() a: Actor, @Query() q: ListQuery) { return this.svc.list(a, q); }
  @Post() @HttpCode(200) @RequirePermissions('expense.create')
  create(@CurrentActor() a: Actor, @Body() dto: CreateDto) { return this.svc.create(a, dto); }
  @Post(':id/void') @HttpCode(200) @RequirePermissions('expense.approve')
  voidIt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidDto) { return this.svc.voidIt(a, id, dto); }
}

@Module({ controllers: [NonCashController], providers: [NonCashService] })
export class NonCashModule {}

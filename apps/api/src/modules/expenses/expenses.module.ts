import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PoolClient } from 'pg';
import { cashTotals } from '../../common/cash';
import { AuditService } from '../../common/audit.service';
import { isValidDate } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions, hasPerm } from '../../common/request-context';
import { DbService } from '../../db/db.service';

class CategoryDto { @IsString() @MinLength(1) @MaxLength(60) name!: string; }
class PatchCategoryDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class CreateExpenseDto {
  @IsUUID() id!: string;
  @IsUUID() categoryId!: string;
  @IsString() @MinLength(3) @MaxLength(200) description!: string;
  /** Rupiah bulat. */
  @Type(() => Number) @IsInt() @Min(1) amount!: number;
  @IsIn(['CASH_DRAWER', 'OTHER']) source!: 'CASH_DRAWER' | 'OTHER';
  /** YYYY-MM-DD. Hanya untuk sumber OTHER; pengeluaran laci selalu bertanggal hari ini. Tidak boleh di masa depan. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
  @IsOptional() @IsString() @MaxLength(100) receiptRef?: string;
}
class ReasonDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class SettingsDto {
  /** null = tanpa persetujuan. */
  @ValidateIf((o: SettingsDto) => o.approvalLimit !== null) @Type(() => Number) @IsInt() @Min(0) approvalLimit!: number | null;
}

const EXP_SQL = `
  SELECT e.id, e.expense_date::text AS "date", e.category_id AS "categoryId", c.name AS "categoryName", e.description, e.amount, e.source, e.cash_session_id AS "cashSessionId",
         e.receipt_ref AS "receiptRef", e.status, e.reject_reason AS "rejectReason", e.void_reason AS "voidReason", e.created_at AS "createdAt",
         u.full_name AS "createdByName", ap.full_name AS "approvedByName"
    FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.created_by LEFT JOIN users ap ON ap.id=e.approved_by`;

@Injectable()
export class ExpensesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async get(a: Actor, id: string) {
    const r = (await this.db.query(`${EXP_SQL} WHERE e.id=$1 AND e.store_id=$2`, [id, a.storeId])).rows[0];
    if (!r) throw notFound('Pengeluaran');
    return r;
  }

  /** Kunci shift, lalu pastikan pengeluaran laci tidak membuat saldo kas sistem negatif. */
  private async assertDrawerCash(c: PoolClient, sessionId: string, amount: number) {
    const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 FOR UPDATE', [sessionId])).rows[0];
    if (!s || s.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift terkait sudah ditutup; pengeluaran laci tidak bisa diubah lagi');
    const { expected } = await cashTotals(c, sessionId);
    if (expected - amount < 0) throw conflict('INSUFFICIENT_CASH', `Kas laci tidak cukup (saldo sistem ${expected}, pengeluaran ${amount})`);
  }

  async create(a: Actor, dto: CreateExpenseDto) {
    await this.db.tx(async (c) => {
      const prev = (await c.query('SELECT 1 FROM expenses WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) return; // kirim ulang
      const cat = (await c.query<{ is_active: boolean }>('SELECT is_active FROM expense_categories WHERE id=$1 AND store_id=$2', [dto.categoryId, a.storeId])).rows[0];
      if (!cat) throw notFound('Kategori');
      if (!cat.is_active) throw conflict('CATEGORY_INACTIVE', 'Kategori nonaktif');
      const store = (await c.query<{ today: string; lim: number | null }>(
        `SELECT (now() AT TIME ZONE timezone)::date::text AS today, expense_approval_limit AS lim FROM stores WHERE id=$1`, [a.storeId])).rows[0];
      let date = store.today;
      let sessionId: string | null = null;
      if (dto.source === 'CASH_DRAWER') {
        if (dto.date && dto.date !== store.today) throw badRequest('VALIDATION_ERROR', 'Pengeluaran dari laci selalu bertanggal hari ini');
        const s = (await c.query<{ id: string }>(`SELECT id FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
        if (!s) throw conflict('NO_OPEN_SHIFT', 'Buka shift terlebih dahulu untuk mencatat pengeluaran dari laci');
        sessionId = s.id;
      } else if (dto.date) {
        if (dto.date > store.today) throw badRequest('DATE_IN_FUTURE', 'Tanggal pengeluaran tidak boleh di masa depan');
        if (!isValidDate(dto.date)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
        date = dto.date;
      }
      const needsApproval = store.lim !== null && dto.amount > store.lim && !hasPerm(a, 'expense.approve');
      if (dto.source === 'CASH_DRAWER' && !needsApproval) await this.assertDrawerCash(c, sessionId!, dto.amount);
      const status = needsApproval ? 'PENDING_APPROVAL' : 'APPROVED';
      await c.query(
        `INSERT INTO expenses(id, store_id, expense_date, category_id, description, amount, source, cash_session_id, receipt_ref, status, created_by, approved_by, approved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $10='APPROVED' THEN now() END)`,
        [dto.id, a.storeId, date, dto.categoryId, dto.description.trim(), dto.amount, dto.source, sessionId, dto.receiptRef?.trim() || null, status, a.id, status === 'APPROVED' ? a.id : null]);
      await this.audit.log(a, a.storeId, 'expense.created', 'expense', dto.id, { amount: dto.amount, source: dto.source, categoryId: dto.categoryId, status, date }, c);
    });
    return this.get(a, dto.id);
  }

  private async lock(c: PoolClient, a: Actor, id: string) {
    const e = (await c.query<{ status: string; source: string; amount: number; cash_session_id: string | null }>(
      'SELECT status, source, amount, cash_session_id FROM expenses WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!e) throw notFound('Pengeluaran');
    return e;
  }

  async approve(a: Actor, id: string) {
    await this.db.tx(async (c) => {
      const e = await this.lock(c, a, id);
      if (e.status === 'APPROVED') return;
      if (e.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'Hanya pengeluaran yang menunggu persetujuan yang bisa disetujui');
      if (e.source === 'CASH_DRAWER') await this.assertDrawerCash(c, e.cash_session_id!, e.amount);
      await c.query(`UPDATE expenses SET status='APPROVED', approved_by=$2, approved_at=now() WHERE id=$1`, [id, a.id]);
      await this.audit.log(a, a.storeId, 'expense.approved', 'expense', id, { amount: e.amount }, c);
    });
    return this.get(a, id);
  }

  async reject(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const e = await this.lock(c, a, id);
      if (e.status === 'REJECTED') return;
      if (e.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'Hanya pengeluaran yang menunggu persetujuan yang bisa ditolak');
      await c.query(`UPDATE expenses SET status='REJECTED', reject_reason=$2 WHERE id=$1`, [id, dto.reason.trim()]);
      await this.audit.log(a, a.storeId, 'expense.rejected', 'expense', id, { reason: dto.reason }, c);
    });
    return this.get(a, id);
  }

  /** Pengeluaran tidak dihapus; dibatalkan dengan alasan. Pengeluaran laci hanya bisa dibatalkan selama shiftnya masih terbuka. */
  async voidExpense(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const e = await this.lock(c, a, id);
      if (e.status === 'VOIDED') return;
      if (e.status !== 'APPROVED') throw conflict('NOT_APPROVED', 'Hanya pengeluaran yang sudah disetujui yang bisa dibatalkan');
      if (e.source === 'CASH_DRAWER') {
        const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 FOR UPDATE', [e.cash_session_id])).rows[0];
        if (s?.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift terkait sudah ditutup; angka tutup kas tidak boleh berubah');
      }
      await c.query(`UPDATE expenses SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      await this.audit.log(a, a.storeId, 'expense.voided', 'expense', id, { amount: e.amount, reason: dto.reason }, c);
    });
    return this.get(a, id);
  }
}

@Controller('expenses')
export class ExpensesController {
  constructor(private readonly svc: ExpensesService, private readonly db: DbService, private readonly audit: AuditService) {}

  @Get('categories') @RequirePermissions('expense.create')
  async categories(@CurrentActor() a: Actor) {
    return (await this.db.query('SELECT id, name, is_active AS "isActive", is_sample AS "isSample" FROM expense_categories WHERE store_id=$1 ORDER BY name', [a.storeId])).rows;
  }
  @Post('categories') @HttpCode(200) @RequirePermissions('expense.approve')
  async createCategory(@CurrentActor() a: Actor, @Body() dto: CategoryDto) {
    try {
      return await this.db.tx(async (c) => {
        const r = (await c.query('INSERT INTO expense_categories(store_id,name) VALUES ($1,$2) RETURNING id, name, is_active AS "isActive", is_sample AS "isSample"', [a.storeId, dto.name.trim()])).rows[0];
        await this.audit.log(a, a.storeId, 'expense.category_created', 'expense_category', r.id, { name: dto.name }, c);
        return r;
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('CATEGORY_EXISTS', 'Kategori sudah ada');
      throw e;
    }
  }
  @Patch('categories/:id') @RequirePermissions('expense.approve')
  async patchCategory(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchCategoryDto) {
    return this.db.tx(async (c) => {
      const r = (await c.query('UPDATE expense_categories SET name=COALESCE($3,name), is_active=COALESCE($4,is_active) WHERE id=$1 AND store_id=$2 RETURNING id, name, is_active AS "isActive", is_sample AS "isSample"',
        [id, a.storeId, dto.name?.trim() ?? null, dto.isActive ?? null])).rows[0];
      if (!r) throw notFound('Kategori');
      await this.audit.log(a, a.storeId, 'expense.category_updated', 'expense_category', id, { ...dto }, c);
      return r;
    });
  }

  @Get('settings') @RequirePermissions('expense.create')
  async settings(@CurrentActor() a: Actor) {
    const r = (await this.db.query<{ lim: number | null }>('SELECT expense_approval_limit AS lim FROM stores WHERE id=$1', [a.storeId])).rows[0];
    return { approvalLimit: r.lim };
  }
  @Put('settings') @RequirePermissions('expense.approve')
  async putSettings(@CurrentActor() a: Actor, @Body() dto: SettingsDto) {
    await this.db.tx(async (c) => {
      await c.query('UPDATE stores SET expense_approval_limit=$2 WHERE id=$1', [a.storeId, dto.approvalLimit]);
      await this.audit.log(a, a.storeId, 'expense.limit_changed', 'store', a.storeId, { approvalLimit: dto.approvalLimit }, c);
    });
    return { approvalLimit: dto.approvalLimit };
  }

  @Get() @RequirePermissions('expense.create')
  async list(@CurrentActor() a: Actor, @Query('from') from?: string, @Query('to') to?: string, @Query('status') status?: string, @Query('categoryId') categoryId?: string, @Query('limit') limit?: string) {
    const ok = (s?: string) => (s && isValidDate(s) ? s : null);
    const lim = Math.min(200, Math.max(1, Number(limit) || 100));
    return (await this.db.query(
      `${EXP_SQL} WHERE e.store_id=$1 AND ($2::date IS NULL OR e.expense_date >= $2) AND ($3::date IS NULL OR e.expense_date <= $3) AND ($4::text IS NULL OR e.status=$4)
         AND ($5::uuid IS NULL OR e.category_id=$5) ORDER BY e.expense_date DESC, e.created_at DESC LIMIT $6`,
      [a.storeId, ok(from), ok(to), status ?? null, categoryId && /^[0-9a-f-]{36}$/i.test(categoryId) ? categoryId : null, lim])).rows;
  }
  @Post() @HttpCode(200) @RequirePermissions('expense.create')
  create(@CurrentActor() a: Actor, @Body() dto: CreateExpenseDto) { return this.svc.create(a, dto); }
  @Post(':id/approve') @HttpCode(200) @RequirePermissions('expense.approve')
  approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.approve(a, id); }
  @Post(':id/reject') @HttpCode(200) @RequirePermissions('expense.approve')
  reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.reject(a, id, dto); }
  @Post(':id/void') @HttpCode(200) @RequirePermissions('expense.approve')
  void_(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.voidExpense(a, id, dto); }
}

@Module({ controllers: [ExpensesController], providers: [ExpensesService] })
export class ExpensesModule {}

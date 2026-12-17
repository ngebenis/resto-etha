import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PoolClient } from 'pg';
import { assertDrawerCash } from '../../common/cash';
import { AuditService } from '../../common/audit.service';
import { isValidDate } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions, hasPerm } from '../../common/request-context';
import { DbService } from '../../db/db.service';

const ATT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
class CategoryDto {
  @IsString() @MinLength(1) @MaxLength(60) name!: string;
  @IsOptional() @IsIn(['FOOD', 'PETTY_CASH']) group?: 'FOOD' | 'PETTY_CASH';
}
class PatchCategoryDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsIn(['FOOD', 'PETTY_CASH']) group?: 'FOOD' | 'PETTY_CASH';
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
class AttachmentDto {
  @IsUUID() id!: string;
  @IsString() @MinLength(1) @MaxLength(120) filename!: string;
  @IsIn(ATT_TYPES) contentType!: string;
  @IsString() @MinLength(8) dataBase64!: string;
}
class ReasonDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class SettingsDto {
  /** null = tanpa persetujuan. */
  @ValidateIf((o: SettingsDto) => o.approvalLimit !== null) @Type(() => Number) @IsInt() @Min(0) approvalLimit!: number | null;
}

const ATT_MAX_BYTES = 3 * 1024 * 1024;
const ATT_MAX_COUNT = 3;

/** Cek tanda tangan berkas (magic bytes) agar content-type tidak bisa dipalsukan. */
export function sniffType(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

const EXP_SQL = `
  SELECT e.id, e.expense_date::text AS "date", e.category_id AS "categoryId", c.name AS "categoryName", e.description, e.amount, e.source, e.cash_session_id AS "cashSessionId",
         e.receipt_ref AS "receiptRef", e.status, e.reject_reason AS "rejectReason", e.void_reason AS "voidReason", e.created_at AS "createdAt",
         u.full_name AS "createdByName", ap.full_name AS "approvedByName",
         (SELECT count(*)::int FROM expense_attachments x WHERE x.expense_id=e.id AND x.removed_at IS NULL) AS "attachmentCount"
    FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.created_by LEFT JOIN users ap ON ap.id=e.approved_by`;

@Injectable()
export class ExpensesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async get(a: Actor, id: string) {
    const r = (await this.db.query(`${EXP_SQL} WHERE e.id=$1 AND e.store_id=$2`, [id, a.storeId])).rows[0];
    if (!r) throw notFound('Pengeluaran');
    return r;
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
      if (dto.source === 'CASH_DRAWER' && !needsApproval) await assertDrawerCash(c, sessionId!, dto.amount);
      const status = needsApproval ? 'PENDING_APPROVAL' : 'APPROVED';
      await c.query(
        `INSERT INTO expenses(id, store_id, expense_date, category_id, description, amount, source, cash_session_id, receipt_ref, status, created_by, approved_by, approved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $10='APPROVED' THEN now() END)`,
        [dto.id, a.storeId, date, dto.categoryId, dto.description.trim(), dto.amount, dto.source, sessionId, dto.receiptRef?.trim() || null, status, a.id, status === 'APPROVED' ? a.id : null]);
      await this.audit.log(a, a.storeId, 'expense.created', 'expense', dto.id, { amount: dto.amount, source: dto.source, categoryId: dto.categoryId, status, date }, c);
    });
    return this.get(a, dto.id);
  }

  private async visible(c: PoolClient, a: Actor, id: string) {
    const e = (await c.query<{ created_by: string }>('SELECT created_by FROM expenses WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!e) throw notFound('Pengeluaran');
    return e;
  }

  async listAttachments(a: Actor, id: string) {
    await this.get(a, id);
    return (await this.db.query(
      `SELECT x.id, x.filename, x.content_type AS "contentType", x.size_bytes AS "sizeBytes", x.created_at AS "createdAt", u.full_name AS "createdByName"
         FROM expense_attachments x JOIN users u ON u.id=x.created_by WHERE x.expense_id=$1 AND x.store_id=$2 AND x.removed_at IS NULL ORDER BY x.created_at`, [id, a.storeId])).rows;
  }

  async addAttachment(a: Actor, id: string, dto: AttachmentDto) {
    const b64 = dto.dataBase64.replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw badRequest('VALIDATION_ERROR', 'Data lampiran bukan base64 yang valid');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0) throw badRequest('VALIDATION_ERROR', 'Lampiran kosong');
    if (buf.length > ATT_MAX_BYTES) throw badRequest('ATTACHMENT_TOO_LARGE', 'Lampiran maksimal 3 MB');
    const real = sniffType(buf);
    if (!real || real !== dto.contentType) throw badRequest('ATTACHMENT_TYPE_INVALID', 'Isi berkas tidak sesuai jenis yang dinyatakan (hanya JPEG, PNG, WebP, PDF)');
    await this.db.tx(async (c) => {
      const e = await this.visible(c, a, id);
      if (e.created_by !== a.id && !hasPerm(a, 'expense.approve')) throw forbidden('Hanya pencatat atau approver yang boleh melampirkan bukti');
      const prev = (await c.query<{ expense_id: string }>('SELECT expense_id FROM expense_attachments WHERE id=$1', [dto.id])).rows[0];
      if (prev) {
        if (prev.expense_id !== id) throw conflict('ATTACHMENT_ID_USED', 'ID lampiran sudah dipakai');
        return; // kirim ulang
      }
      const n = (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM expense_attachments WHERE expense_id=$1 AND removed_at IS NULL', [id])).rows[0].n;
      if (n >= ATT_MAX_COUNT) throw conflict('ATTACHMENT_LIMIT', `Maksimal ${ATT_MAX_COUNT} lampiran per pengeluaran`);
      await c.query(
        `INSERT INTO expense_attachments(id, store_id, expense_id, filename, content_type, size_bytes, data, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [dto.id, a.storeId, id, dto.filename.trim().slice(0, 120), real, buf.length, buf, a.id]);
      await this.audit.log(a, a.storeId, 'expense.attachment_added', 'expense', id, { attachmentId: dto.id, contentType: real, sizeBytes: buf.length }, c);
    });
    return this.listAttachments(a, id);
  }

  async getAttachment(a: Actor, attId: string) {
    const r = (await this.db.query<{ filename: string; content_type: string; data: Buffer }>(
      'SELECT filename, content_type, data FROM expense_attachments WHERE id=$1 AND store_id=$2 AND removed_at IS NULL', [attId, a.storeId])).rows[0];
    if (!r) throw notFound('Lampiran');
    return { filename: r.filename, contentType: r.content_type, dataBase64: r.data.toString('base64') };
  }

  async removeAttachment(a: Actor, attId: string, dto: ReasonDto) {
    const expenseId = await this.db.tx(async (c) => {
      const r = (await c.query<{ expense_id: string; removed_at: string | null }>('SELECT expense_id, removed_at FROM expense_attachments WHERE id=$1 AND store_id=$2 FOR UPDATE', [attId, a.storeId])).rows[0];
      if (!r) throw notFound('Lampiran');
      if (!r.removed_at) {
        await c.query('UPDATE expense_attachments SET removed_at=now(), removed_by=$2, remove_reason=$3 WHERE id=$1', [attId, a.id, dto.reason.trim()]);
        await this.audit.log(a, a.storeId, 'expense.attachment_removed', 'expense', r.expense_id, { attachmentId: attId, reason: dto.reason }, c);
      }
      return r.expense_id;
    });
    return this.listAttachments(a, expenseId);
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
      if (e.source === 'CASH_DRAWER') await assertDrawerCash(c, e.cash_session_id!, e.amount);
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
    return (await this.db.query('SELECT id, name, is_active AS "isActive", is_sample AS "isSample", expense_group AS "group" FROM expense_categories WHERE store_id=$1 ORDER BY name', [a.storeId])).rows;
  }
  @Post('categories') @HttpCode(200) @RequirePermissions('expense.approve')
  async createCategory(@CurrentActor() a: Actor, @Body() dto: CategoryDto) {
    try {
      return await this.db.tx(async (c) => {
        const r = (await c.query('INSERT INTO expense_categories(store_id,name,expense_group) VALUES ($1,$2,$3) RETURNING id, name, is_active AS "isActive", is_sample AS "isSample", expense_group AS "group"', [a.storeId, dto.name.trim(), dto.group ?? 'PETTY_CASH'])).rows[0];
        await this.audit.log(a, a.storeId, 'expense.category_created', 'expense_category', r.id, { name: dto.name, group: dto.group ?? 'PETTY_CASH' }, c);
        return r;
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('CATEGORY_EXISTS', 'Kategori sudah ada');
      throw e;
    }
  }
  @Patch('categories/:id') @RequirePermissions('expense.approve')
  async patchCategory(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchCategoryDto) {
    try {
    return await this.db.tx(async (c) => {
      const r = (await c.query('UPDATE expense_categories SET name=COALESCE($3,name), is_active=COALESCE($4,is_active), expense_group=COALESCE($5,expense_group) WHERE id=$1 AND store_id=$2 RETURNING id, name, is_active AS "isActive", is_sample AS "isSample", expense_group AS "group"',
        [id, a.storeId, dto.name?.trim() ?? null, dto.isActive ?? null, dto.group ?? null])).rows[0];
      if (!r) throw notFound('Kategori');
      await this.audit.log(a, a.storeId, 'expense.category_updated', 'expense_category', id, { ...dto }, c);
      return r;
    });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('CATEGORY_EXISTS', 'Kategori sudah ada');
      throw e;
    }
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
  @Get('attachments/:attId') @RequirePermissions('expense.create')
  attachment(@CurrentActor() a: Actor, @Param('attId', ParseUUIDPipe) attId: string) { return this.svc.getAttachment(a, attId); }
  @Post('attachments/:attId/remove') @HttpCode(200) @RequirePermissions('expense.approve')
  removeAtt(@CurrentActor() a: Actor, @Param('attId', ParseUUIDPipe) attId: string, @Body() dto: ReasonDto) { return this.svc.removeAttachment(a, attId, dto); }
  @Get(':id/attachments') @RequirePermissions('expense.create')
  attachments(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.listAttachments(a, id); }
  @Post(':id/attachments') @HttpCode(200) @RequirePermissions('expense.create')
  addAtt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AttachmentDto) { return this.svc.addAttachment(a, id, dto); }
  @Post(':id/approve') @HttpCode(200) @RequirePermissions('expense.approve')
  approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.approve(a, id); }
  @Post(':id/reject') @HttpCode(200) @RequirePermissions('expense.approve')
  reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.reject(a, id, dto); }
  @Post(':id/void') @HttpCode(200) @RequirePermissions('expense.approve')
  void_(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.voidExpense(a, id, dto); }
}

@Module({ controllers: [ExpensesController], providers: [ExpensesService] })
export class ExpensesModule {}

import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuditService } from '../../common/audit.service';
import { assertDrawerCash } from '../../common/cash';
import { isValidDate } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
class VendorDto { @IsString() @MinLength(2) @MaxLength(80) name!: string; }
class PatchVendorDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class EntryDto {
  @IsUUID() id!: string;
  @IsUUID() vendorId!: string;
  @IsIn(['QRIS_RECEIVED', 'CASH_PAID']) kind!: 'QRIS_RECEIVED' | 'CASH_PAID';
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000) amount!: number;
  /** Wajib untuk QRIS_RECEIVED: bukti yang sudah diverifikasi kasir di kanal merchant (no. referensi/jam masuk). */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(100) reference?: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsOptional() @Matches(DATE) date?: string;
}
class VoidDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class ListQuery {
  @IsOptional() @IsUUID() vendorId?: string;
  @IsOptional() @Matches(DATE) from?: string;
  @IsOptional() @Matches(DATE) to?: string;
}

const VENDOR_SQL = `
  SELECT v.id, v.name, v.is_active AS "isActive",
         COALESCE(sum(e.amount) FILTER (WHERE e.kind='QRIS_RECEIVED' AND e.status='POSTED'),0) AS "received",
         COALESCE(sum(e.amount) FILTER (WHERE e.kind='CASH_PAID' AND e.status='POSTED'),0) AS "paid",
         COALESCE(sum(CASE WHEN e.status='POSTED' THEN CASE e.kind WHEN 'QRIS_RECEIVED' THEN e.amount ELSE -e.amount END END),0) AS "balance"
    FROM consignment_vendors v LEFT JOIN consignment_entries e ON e.vendor_id=v.id WHERE v.store_id=$1`;
const ENTRY_SQL = `
  SELECT e.id, e.vendor_id AS "vendorId", v.name AS "vendorName", e.kind, e.entry_date::text AS "date", e.amount, e.note, e.reference, e.status, e.void_reason AS "voidReason",
         e.created_at AS "createdAt", u.full_name AS "createdByName"
    FROM consignment_entries e JOIN consignment_vendors v ON v.id=e.vendor_id JOIN users u ON u.id=e.created_by`;

@Injectable()
export class ConsignmentService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async vendors(a: Actor) { return (await this.db.query(`${VENDOR_SQL} GROUP BY v.id ORDER BY v.is_active DESC, v.name`, [a.storeId])).rows; }
  private async vendor(a: Actor, id: string) {
    const r = (await this.db.query(`${VENDOR_SQL} AND v.id=$2 GROUP BY v.id`, [a.storeId, id])).rows[0];
    if (!r) throw notFound('Penitip');
    return r;
  }

  async createVendor(a: Actor, dto: VendorDto) {
    const id = await this.db.tx(async (c) => {
      if ((await c.query('SELECT 1 FROM consignment_vendors WHERE store_id=$1 AND lower(btrim(name))=lower(btrim($2))', [a.storeId, dto.name])).rowCount) throw conflict('VENDOR_NAME_EXISTS', 'Nama penitip sudah ada');
      const r = (await c.query<{ id: string }>('INSERT INTO consignment_vendors(store_id, name, created_by) VALUES ($1,$2,$3) RETURNING id', [a.storeId, dto.name.trim(), a.id])).rows[0];
      await this.audit.log(a, a.storeId, 'consignment.vendor.created', 'consignment_vendor', r.id, { name: dto.name.trim() }, c);
      return r.id;
    });
    return this.vendor(a, id);
  }

  async patchVendor(a: Actor, id: string, dto: PatchVendorDto) {
    await this.db.tx(async (c) => {
      const name = dto.name?.trim();
      if (name && (await c.query('SELECT 1 FROM consignment_vendors WHERE store_id=$1 AND lower(btrim(name))=lower($2) AND id<>$3', [a.storeId, name, id])).rowCount) throw conflict('VENDOR_NAME_EXISTS', 'Nama penitip sudah ada');
      const r = await c.query('UPDATE consignment_vendors SET name=COALESCE($3,name), is_active=COALESCE($4,is_active) WHERE id=$1 AND store_id=$2 RETURNING id', [id, a.storeId, name ?? null, dto.isActive ?? null]);
      if (!r.rowCount) throw notFound('Penitip');
      await this.audit.log(a, a.storeId, 'consignment.vendor.updated', 'consignment_vendor', id, { ...dto }, c);
    });
    return this.vendor(a, id);
  }

  async entries(a: Actor, q: ListQuery) {
    for (const d of [q.from, q.to]) if (d && !isValidDate(d)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
    return (await this.db.query(
      `${ENTRY_SQL} WHERE e.store_id=$1 AND ($2::uuid IS NULL OR e.vendor_id=$2) AND ($3::date IS NULL OR e.entry_date>=$3) AND ($4::date IS NULL OR e.entry_date<=$4)
        ORDER BY e.entry_date DESC, e.created_at DESC LIMIT 300`, [a.storeId, q.vendorId ?? null, q.from ?? null, q.to ?? null])).rows;
  }

  async createEntry(a: Actor, dto: EntryDto) {
    await this.db.tx(async (c) => {
      const prev = (await c.query<{ vendor_id: string }>('SELECT vendor_id FROM consignment_entries WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) { if (prev.vendor_id !== dto.vendorId) throw conflict('ID_CONFLICT', 'ID sudah dipakai'); return; } // kirim ulang
      const v = (await c.query<{ is_active: boolean }>('SELECT is_active FROM consignment_vendors WHERE id=$1 AND store_id=$2 FOR UPDATE', [dto.vendorId, a.storeId])).rows[0];
      if (!v) throw notFound('Penitip');
      if (!v.is_active) throw conflict('VENDOR_INACTIVE', 'Penitip nonaktif');
      const today = (await c.query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM stores WHERE id=$1`, [a.storeId])).rows[0].d;
      const date = dto.date ?? today;
      if (!isValidDate(date)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
      if (date > today) throw badRequest('DATE_IN_FUTURE', 'Tanggal tidak boleh di masa depan');
      let sessionId: string | null = null;
      if (dto.kind === 'QRIS_RECEIVED') {
        if (!dto.reference?.trim()) throw badRequest('REFERENCE_REQUIRED', 'Bukti QRIS wajib diisi: verifikasi dulu di aplikasi/kanal merchant, jangan hanya dari pengakuan pelanggan');
      } else {
        if (date !== today) throw badRequest('VALIDATION_ERROR', 'Pembayaran tunai dari laci selalu bertanggal hari ini');
        const s = (await c.query<{ id: string }>(`SELECT id FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
        if (!s) throw conflict('NO_OPEN_SHIFT', 'Buka shift terlebih dahulu untuk membayar titipan dari laci');
        sessionId = s.id;
        const bal = Number((await c.query<{ b: number }>(`SELECT COALESCE(sum(CASE kind WHEN 'QRIS_RECEIVED' THEN amount ELSE -amount END),0)::numeric AS b FROM consignment_entries WHERE vendor_id=$1 AND status='POSTED'`, [dto.vendorId])).rows[0].b);
        if (dto.amount > bal) throw conflict('PAYOUT_EXCEEDS_BALANCE', `Pembayaran melebihi utang titipan (saldo ${bal}). Catat dulu QRIS yang masuk.`);
        await assertDrawerCash(c, sessionId, dto.amount);
      }
      await c.query(
        `INSERT INTO consignment_entries(id, store_id, vendor_id, kind, entry_date, amount, note, reference, cash_session_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [dto.id, a.storeId, dto.vendorId, dto.kind, date, dto.amount, dto.note?.trim() || null, dto.reference?.trim() || null, sessionId, a.id]);
      await this.audit.log(a, a.storeId, 'consignment.entry.created', 'consignment_entry', dto.id, { vendorId: dto.vendorId, kind: dto.kind, amount: dto.amount, date, cashSessionId: sessionId }, c);
    });
    return (await this.db.query(`${ENTRY_SQL} WHERE e.id=$1 AND e.store_id=$2`, [dto.id, a.storeId])).rows[0];
  }

  async voidEntry(a: Actor, id: string, dto: VoidDto) {
    await this.db.tx(async (c) => {
      const e = (await c.query<{ status: string; kind: string; amount: number; vendor_id: string; cash_session_id: string | null }>(
        'SELECT status, kind, amount, vendor_id, cash_session_id FROM consignment_entries WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!e) throw notFound('Catatan titipan');
      if (e.status === 'VOIDED') return;
      await c.query('SELECT 1 FROM consignment_vendors WHERE id=$1 FOR UPDATE', [e.vendor_id]);
      if (e.kind === 'CASH_PAID') {
        const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 FOR UPDATE', [e.cash_session_id])).rows[0];
        if (s?.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift terkait sudah ditutup; pembayaran tidak bisa dibatalkan');
      } else {
        const bal = Number((await c.query<{ b: number }>(`SELECT COALESCE(sum(CASE kind WHEN 'QRIS_RECEIVED' THEN amount ELSE -amount END),0)::numeric AS b FROM consignment_entries WHERE vendor_id=$1 AND status='POSTED'`, [e.vendor_id])).rows[0].b);
        if (bal - e.amount < 0) throw conflict('BALANCE_NEGATIVE', 'Pembatalan membuat saldo titipan negatif (sudah dibayarkan). Batalkan dulu pembayarannya.');
      }
      await c.query(`UPDATE consignment_entries SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      await this.audit.log(a, a.storeId, 'consignment.entry.voided', 'consignment_entry', id, { reason: dto.reason, kind: e.kind, amount: e.amount }, c);
    });
    return (await this.db.query(`${ENTRY_SQL} WHERE e.id=$1 AND e.store_id=$2`, [id, a.storeId])).rows[0];
  }
}

@ApiTags('consignment')
@Controller('consignment')
export class ConsignmentController {
  constructor(private readonly svc: ConsignmentService) {}
  @Get('vendors') @RequirePermissions('consignment.record')
  vendors(@CurrentActor() a: Actor) { return this.svc.vendors(a); }
  @Post('vendors') @RequirePermissions('consignment.manage')
  createVendor(@CurrentActor() a: Actor, @Body() dto: VendorDto) { return this.svc.createVendor(a, dto); }
  @Patch('vendors/:id') @RequirePermissions('consignment.manage')
  patchVendor(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchVendorDto) { return this.svc.patchVendor(a, id, dto); }
  @Get('entries') @RequirePermissions('consignment.record')
  entries(@CurrentActor() a: Actor, @Query() q: ListQuery) { return this.svc.entries(a, q); }
  @Post('entries') @HttpCode(200) @RequirePermissions('consignment.record')
  createEntry(@CurrentActor() a: Actor, @Body() dto: EntryDto) { return this.svc.createEntry(a, dto); }
  @Post('entries/:id/void') @HttpCode(200) @RequirePermissions('consignment.manage')
  voidEntry(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidDto) { return this.svc.voidEntry(a, id, dto); }
}

@Module({ controllers: [ConsignmentController], providers: [ConsignmentService] })
export class ConsignmentModule {}

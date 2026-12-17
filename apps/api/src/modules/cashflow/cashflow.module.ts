import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { createHash } from 'node:crypto';
import { PoolClient } from 'pg';
import { ArrayMaxSize, ArrayMinSize, IsArray, ValidateNested } from 'class-validator';
import { AuditService } from '../../common/audit.service';
import { assertDrawerCash } from '../../common/cash';
import { isValidDate } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions, hasPerm } from '../../common/request-context';
import { DbService } from '../../db/db.service';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const IN_KINDS = ['QRIS_SETTLEMENT', 'TRANSFER_IN', 'OTHER_IN'] as const;
const OUT_KINDS = ['BANK_FEE', 'TRANSFER_OUT', 'OTHER_OUT', 'OWNER_WITHDRAWAL'] as const; // ATM_WITHDRAWAL dan CASH_DEPOSIT hanya lewat laci
const ENTRY_KINDS = [...IN_KINDS, ...OUT_KINDS];
const MOVEMENT_KINDS = ['ATM_WITHDRAWAL', 'OWNER_CAPITAL', 'OTHER_IN'] as const;

class AccountDto {
  @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsOptional() @IsString() @MaxLength(60) bankName?: string;
  @IsOptional() @Matches(/^\d{1,4}$/) accountHint?: string;
  /** Rupiah; boleh negatif bila rekening overdraft. */
  @Type(() => Number) @IsInt() @Min(-1_000_000_000_000) @Max(1_000_000_000_000) openingBalance!: number;
  @Matches(DATE) openingDate!: string;
}
class PatchAccountDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(60) bankName?: string;
  @IsOptional() @Matches(/^\d{1,4}$/) accountHint?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class EntryDto {
  @IsUUID() id!: string;
  @IsUUID() bankAccountId!: string;
  @Matches(DATE) date!: string;
  @IsIn(ENTRY_KINDS) kind!: (typeof ENTRY_KINDS)[number];
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000_000) amount!: number;
  @IsString() @MinLength(3) @MaxLength(200) description!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
}
const CASH_OUT_KINDS = ['BANK_DEPOSIT', 'OWNER_WITHDRAWAL'] as const;
const IMPORT_IN_KINDS = ['QRIS_SETTLEMENT', 'TRANSFER_IN', 'OTHER_IN'] as const;
const IMPORT_OUT_KINDS = ['BANK_FEE', 'TRANSFER_OUT', 'OTHER_OUT', 'OWNER_WITHDRAWAL'] as const;
class ImportRowDto {
  @Matches(DATE) date!: string;
  @IsIn(['IN', 'OUT']) direction!: 'IN' | 'OUT';
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000_000) amount!: number;
  @IsString() @MinLength(1) @MaxLength(200) description!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  @IsOptional() @IsIn([...IMPORT_IN_KINDS, ...IMPORT_OUT_KINDS]) kind?: string;
  /** Impor walau sudah ada catatan manual dengan tanggal, arah, dan nominal sama. */
  @IsOptional() @IsBoolean() force?: boolean;
}
class ImportDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ImportRowDto) rows!: ImportRowDto[];
}
class CashOutDto {
  @IsUUID() id!: string;
  @IsUUID() cashSessionId!: string;
  @IsIn(CASH_OUT_KINDS) kind!: (typeof CASH_OUT_KINDS)[number];
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000_000) amount!: number;
  @IsString() @MinLength(3) @MaxLength(200) description!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  /** Wajib untuk BANK_DEPOSIT: rekening tujuan setoran. */
  @IsOptional() @IsUUID() bankAccountId?: string;
}
class LimitDto {
  @ValidateIf((o: LimitDto) => o.limit !== null) @Type(() => Number) @IsInt() @Min(0) limit!: number | null;
}
class ReasonDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class ReconcileDto {
  @Matches(DATE) statementDate!: string;
  @Type(() => Number) @IsInt() @Min(-1_000_000_000_000) @Max(1_000_000_000_000) statementBalance!: number;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) note?: string;
}
class MovementDto {
  @IsUUID() id!: string;
  @IsUUID() cashSessionId!: string;
  @IsIn(MOVEMENT_KINDS) kind!: (typeof MOVEMENT_KINDS)[number];
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000_000) amount!: number;
  @IsString() @MinLength(3) @MaxLength(200) description!: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  /** Wajib untuk ATM_WITHDRAWAL: rekening yang dikurangi. */
  @IsOptional() @IsUUID() bankAccountId?: string;
}
class ListEntriesQuery {
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @Matches(DATE) from?: string;
  @IsOptional() @Matches(DATE) to?: string;
}

const ACCOUNT_SQL = `
  SELECT a.id, a.name, a.bank_name AS "bankName", a.account_hint AS "accountHint", a.opening_balance AS "openingBalance", a.opening_date::text AS "openingDate", a.is_active AS "isActive",
         a.opening_balance + COALESCE((SELECT SUM(CASE e.direction WHEN 'IN' THEN e.amount ELSE -e.amount END) FROM bank_entries e WHERE e.bank_account_id=a.id AND e.status='POSTED'),0) AS "bookBalance",
         (SELECT row_to_json(r) FROM (SELECT statement_date::text AS "statementDate", statement_balance AS "statementBalance", book_balance AS "bookBalance", difference, created_at AS "createdAt"
            FROM bank_reconciliations x WHERE x.bank_account_id=a.id ORDER BY statement_date DESC, created_at DESC LIMIT 1) r) AS "lastReconciliation"
    FROM bank_accounts a WHERE a.store_id=$1`;
const ENTRY_SQL = `
  SELECT e.id, e.bank_account_id AS "bankAccountId", a.name AS "accountName", e.entry_date::text AS "date", e.kind, e.direction, e.amount, e.description, e.reference, e.status,
         e.void_reason AS "voidReason", e.created_at AS "createdAt", u.full_name AS "createdByName", m.id AS "cashMovementId"
    FROM bank_entries e JOIN bank_accounts a ON a.id=e.bank_account_id JOIN users u ON u.id=e.created_by LEFT JOIN cash_movements m ON m.bank_entry_id=e.id`;
const MOVE_SQL = `
  SELECT m.id, m.cash_session_id AS "cashSessionId", m.kind, m.amount, m.description, m.reference, m.status, m.void_reason AS "voidReason", m.bank_entry_id AS "bankEntryId",
         ba.name AS "bankAccountName", m.created_at AS "createdAt", u.full_name AS "createdByName"
    FROM cash_movements m JOIN users u ON u.id=m.created_by LEFT JOIN bank_entries be ON be.id=m.bank_entry_id LEFT JOIN bank_accounts ba ON ba.id=be.bank_account_id`;

@Injectable()
export class CashflowService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private async today(c: { query: PoolClient['query'] }, storeId: string): Promise<string> {
    return (await (c as PoolClient).query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM stores WHERE id=$1`, [storeId])).rows[0].d;
  }

  // ===== Rekening =====
  async accounts(a: Actor) { return (await this.db.query(`${ACCOUNT_SQL} ORDER BY a.is_active DESC, a.name`, [a.storeId])).rows; }
  private async account(a: Actor, id: string) {
    const r = (await this.db.query(`${ACCOUNT_SQL} AND a.id=$2`, [a.storeId, id])).rows[0];
    if (!r) throw notFound('Rekening');
    return r;
  }

  async createAccount(a: Actor, dto: AccountDto) {
    if (!isValidDate(dto.openingDate)) throw badRequest('VALIDATION_ERROR', 'Tanggal saldo awal tidak valid');
    const id = await this.db.tx(async (c) => {
      if (dto.openingDate > (await this.today(c, a.storeId))) throw badRequest('DATE_IN_FUTURE', 'Tanggal saldo awal tidak boleh di masa depan');
      if ((await c.query('SELECT 1 FROM bank_accounts WHERE store_id=$1 AND lower(name)=lower($2)', [a.storeId, dto.name.trim()])).rowCount) throw conflict('ACCOUNT_NAME_EXISTS', 'Nama rekening sudah dipakai');
      const r = (await c.query<{ id: string }>(
        `INSERT INTO bank_accounts(store_id, name, bank_name, account_hint, opening_balance, opening_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [a.storeId, dto.name.trim(), dto.bankName?.trim() || null, dto.accountHint ?? null, dto.openingBalance, dto.openingDate, a.id])).rows[0];
      await this.audit.log(a, a.storeId, 'bank.account.created', 'bank_account', r.id, { name: dto.name.trim(), openingBalance: dto.openingBalance, openingDate: dto.openingDate }, c);
      return r.id;
    });
    return this.account(a, id);
  }

  async patchAccount(a: Actor, id: string, dto: PatchAccountDto) {
    await this.db.tx(async (c) => {
      const name = dto.name?.trim();
      if (name && (await c.query('SELECT 1 FROM bank_accounts WHERE store_id=$1 AND lower(name)=lower($2) AND id<>$3', [a.storeId, name, id])).rowCount) throw conflict('ACCOUNT_NAME_EXISTS', 'Nama rekening sudah dipakai');
      const r = await c.query(
        `UPDATE bank_accounts SET name=COALESCE($3,name), bank_name=COALESCE($4,bank_name), account_hint=COALESCE($5,account_hint), is_active=COALESCE($6,is_active) WHERE id=$1 AND store_id=$2 RETURNING id`,
        [id, a.storeId, name ?? null, dto.bankName?.trim() ?? null, dto.accountHint ?? null, dto.isActive ?? null]);
      if (!r.rowCount) throw notFound('Rekening');
      await this.audit.log(a, a.storeId, 'bank.account.updated', 'bank_account', id, { ...dto }, c);
    });
    return this.account(a, id);
  }

  // ===== Mutasi =====
  private async lockAccount(c: PoolClient, a: Actor, id: string, forEntryDate?: string) {
    const acc = (await c.query<{ is_active: boolean; opening_date: string }>(
      'SELECT is_active, opening_date::text FROM bank_accounts WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!acc) throw notFound('Rekening');
    if (!acc.is_active) throw conflict('ACCOUNT_INACTIVE', 'Rekening nonaktif');
    if (forEntryDate) {
      if (!isValidDate(forEntryDate)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
      if (forEntryDate > (await this.today(c, a.storeId))) throw badRequest('DATE_IN_FUTURE', 'Tanggal tidak boleh di masa depan');
      if (forEntryDate < acc.opening_date) throw badRequest('DATE_BEFORE_OPENING', `Tanggal tidak boleh sebelum tanggal saldo awal rekening (${acc.opening_date})`);
    }
  }

  async entries(a: Actor, q: ListEntriesQuery) {
    for (const d of [q.from, q.to]) if (d && !isValidDate(d)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
    return (await this.db.query(
      `${ENTRY_SQL} WHERE e.store_id=$1 AND ($2::uuid IS NULL OR e.bank_account_id=$2) AND ($3::date IS NULL OR e.entry_date>=$3) AND ($4::date IS NULL OR e.entry_date<=$4)
        ORDER BY e.entry_date DESC, e.created_at DESC LIMIT 500`, [a.storeId, q.accountId ?? null, q.from ?? null, q.to ?? null])).rows;
  }

  async createEntry(a: Actor, dto: EntryDto) {
    await this.db.tx(async (c) => {
      const prev = (await c.query<{ bank_account_id: string }>('SELECT bank_account_id FROM bank_entries WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) { if (prev.bank_account_id !== dto.bankAccountId) throw conflict('ID_CONFLICT', 'ID mutasi sudah dipakai'); return; } // kirim ulang
      await this.lockAccount(c, a, dto.bankAccountId, dto.date);
      const dir = (IN_KINDS as readonly string[]).includes(dto.kind) ? 'IN' : 'OUT';
      await c.query(
        `INSERT INTO bank_entries(id, store_id, bank_account_id, entry_date, kind, direction, amount, description, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [dto.id, a.storeId, dto.bankAccountId, dto.date, dto.kind, dir, dto.amount, dto.description.trim(), dto.reference?.trim() || null, a.id]);
      await this.audit.log(a, a.storeId, 'bank.entry.created', 'bank_entry', dto.id, { accountId: dto.bankAccountId, kind: dto.kind, amount: dto.amount, date: dto.date }, c);
    });
    return (await this.db.query(`${ENTRY_SQL} WHERE e.id=$1 AND e.store_id=$2`, [dto.id, a.storeId])).rows[0];
  }

  async voidEntry(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const e = (await c.query<{ status: string; kind: string; amount: number }>('SELECT status, kind, amount FROM bank_entries WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!e) throw notFound('Mutasi');
      if (e.status === 'VOIDED') return;
      if (e.kind === 'ATM_WITHDRAWAL') throw conflict('USE_CASH_MOVEMENT', 'Tarik tunai ATM dibatalkan lewat cash-in laci yang terkait');
      if (e.kind === 'CASH_DEPOSIT') throw conflict('USE_CASH_OUT', 'Setor tunai dibatalkan lewat catatan uang keluar laci yang terkait');
      await c.query(`UPDATE bank_entries SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      await this.audit.log(a, a.storeId, 'bank.entry.voided', 'bank_entry', id, { reason: dto.reason, amount: e.amount, kind: e.kind }, c);
    });
    return (await this.db.query(`${ENTRY_SQL} WHERE e.id=$1 AND e.store_id=$2`, [id, a.storeId])).rows[0];
  }

  // ===== Impor mutasi bank =====
  private suggestKind(r: ImportRowDto) {
    const d = r.description.toLowerCase();
    if (r.direction === 'IN') return /qris|mpan|nobu|gopay|ovo|dana|shopee|linkaja/.test(d) ? 'QRIS_SETTLEMENT' : 'TRANSFER_IN';
    return /biaya|adm\b|admin|fee|pajak|bunga/.test(d) ? 'BANK_FEE' : 'OTHER_OUT';
  }

  /** Hash stabil per baris (rekening+tanggal+arah+nominal+referensi/keterangan) + urutan kemunculan agar baris kembar dalam satu berkas tetap berbeda. */
  private hashRows(accountId: string, rows: ImportRowDto[]) {
    const seen = new Map<string, number>();
    return rows.map((r) => {
      const base = [accountId, r.date, r.direction, r.amount, (r.reference ?? '').trim().toLowerCase() || r.description.trim().toLowerCase().replace(/\s+/g, ' ')].join('|');
      const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
      return createHash('sha256').update(`${base}|${n}`).digest('hex');
    });
  }

  private async classifyImport(c: PoolClient, a: Actor, accountId: string, dto: ImportDto) {
    for (const r of dto.rows) if (!isValidDate(r.date)) throw badRequest('VALIDATION_ERROR', `Tanggal tidak valid: ${r.date}`);
    const acc = (await c.query<{ opening_date: string }>('SELECT opening_date::text FROM bank_accounts WHERE id=$1 AND store_id=$2', [accountId, a.storeId])).rows[0];
    if (!acc) throw notFound('Rekening');
    const today = await this.today(c, a.storeId);
    const hashes = this.hashRows(accountId, dto.rows);
    const imported = new Set((await c.query<{ h: string }>('SELECT import_hash AS h FROM bank_entries WHERE bank_account_id=$1 AND import_hash = ANY($2)', [accountId, hashes])).rows.map((x) => x.h));
    const manual = (await c.query<{ id: string; entry_date: string; direction: string; amount: number }>(
      `SELECT id, entry_date::text, direction, amount::float8 AS amount FROM bank_entries WHERE bank_account_id=$1 AND status='POSTED' AND import_hash IS NULL AND entry_date BETWEEN $2::date AND $3::date`,
      [accountId, dto.rows.map((r) => r.date).sort()[0], dto.rows.map((r) => r.date).sort().slice(-1)[0]])).rows;
    const claimed = new Set<string>();
    return dto.rows.map((r, i) => {
      let problem: string | null = null; let duplicate: 'IMPORTED' | 'MANUAL' | null = null;
      if (r.date > today) problem = 'Tanggal di masa depan';
      else if (r.date < acc.opening_date) problem = `Sebelum tanggal saldo awal (${acc.opening_date})`;
      const kind = r.kind ?? this.suggestKind(r);
      if (!problem && !((r.direction === 'IN' ? IMPORT_IN_KINDS : IMPORT_OUT_KINDS) as readonly string[]).includes(kind)) problem = 'Jenis tidak sesuai arah mutasi';
      if (imported.has(hashes[i])) duplicate = 'IMPORTED';
      else {
        const m = manual.find((x) => !claimed.has(x.id) && x.entry_date === r.date && x.direction === r.direction && x.amount === r.amount);
        if (m) { duplicate = 'MANUAL'; if (!r.force) claimed.add(m.id); }
      }
      return { index: i, hash: hashes[i], kind, problem, duplicate };
    });
  }

  async importPreview(a: Actor, accountId: string, dto: ImportDto) {
    return this.db.tx(async (c) => ({ rows: await this.classifyImport(c, a, accountId, dto) }));
  }

  async importRows(a: Actor, accountId: string, dto: ImportDto) {
    return this.db.tx(async (c) => {
      await this.lockAccount(c, a, accountId);
      const cls = await this.classifyImport(c, a, accountId, dto);
      const bad = cls.find((x) => x.problem);
      if (bad) throw badRequest('IMPORT_ROW_INVALID', `Baris ${bad.index + 1}: ${bad.problem}`);
      let inserted = 0; let skippedImported = 0; let skippedManual = 0;
      for (const x of cls) {
        const r = dto.rows[x.index];
        if (x.duplicate === 'IMPORTED') { skippedImported++; continue; }
        if (x.duplicate === 'MANUAL' && !r.force) { skippedManual++; continue; }
        await c.query(
          `INSERT INTO bank_entries(id, store_id, bank_account_id, entry_date, kind, direction, amount, description, reference, source, import_hash, created_by)
           VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,'IMPORT',$9,$10)`,
          [a.storeId, accountId, r.date, x.kind, r.direction, r.amount, r.description.trim(), r.reference?.trim() || null, x.hash, a.id]);
        inserted++;
      }
      await this.audit.log(a, a.storeId, 'bank.import', 'bank_account', accountId, { rows: dto.rows.length, inserted, skippedImported, skippedManual }, c);
      return { inserted, skippedImported, skippedManual };
    });
  }

  // ===== Rekonsiliasi =====
  async reconcile(a: Actor, accountId: string, dto: ReconcileDto) {
    if (!isValidDate(dto.statementDate)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
    return this.db.tx(async (c) => {
      const acc = (await c.query<{ opening_balance: number; opening_date: string }>('SELECT opening_balance, opening_date::text FROM bank_accounts WHERE id=$1 AND store_id=$2 FOR UPDATE', [accountId, a.storeId])).rows[0];
      if (!acc) throw notFound('Rekening');
      if (dto.statementDate > (await this.today(c, a.storeId))) throw badRequest('DATE_IN_FUTURE', 'Tanggal mutasi tidak boleh di masa depan');
      if (dto.statementDate < acc.opening_date) throw badRequest('DATE_BEFORE_OPENING', 'Tanggal sebelum saldo awal rekening');
      const book = (await c.query<{ b: number }>(
        `SELECT COALESCE(SUM(CASE direction WHEN 'IN' THEN amount ELSE -amount END),0)::numeric AS b FROM bank_entries WHERE bank_account_id=$1 AND status='POSTED' AND entry_date<=$2`, [accountId, dto.statementDate])).rows[0].b + acc.opening_balance;
      const diff = dto.statementBalance - book;
      if (diff !== 0 && !dto.note?.trim()) throw badRequest('DIFFERENCE_NOTE_REQUIRED', 'Catatan wajib diisi bila saldo bank berbeda dari catatan aplikasi');
      const r = (await c.query<{ id: string }>(
        `INSERT INTO bank_reconciliations(store_id, bank_account_id, statement_date, statement_balance, book_balance, difference, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [a.storeId, accountId, dto.statementDate, dto.statementBalance, book, diff, dto.note?.trim() || null, a.id])).rows[0];
      await this.audit.log(a, a.storeId, 'bank.reconciled', 'bank_account', accountId, { statementDate: dto.statementDate, statementBalance: dto.statementBalance, bookBalance: book, difference: diff }, c);
      return { id: r.id, statementDate: dto.statementDate, statementBalance: dto.statementBalance, bookBalance: book, difference: diff, balanced: diff === 0 };
    });
  }

  async reconciliations(a: Actor, accountId: string) {
    await this.account(a, accountId);
    return (await this.db.query(
      `SELECT r.id, r.statement_date::text AS "statementDate", r.statement_balance AS "statementBalance", r.book_balance AS "bookBalance", r.difference, r.note, r.created_at AS "createdAt", u.full_name AS "createdByName"
         FROM bank_reconciliations r JOIN users u ON u.id=r.created_by WHERE r.bank_account_id=$1 ORDER BY r.statement_date DESC, r.created_at DESC LIMIT 100`, [accountId])).rows;
  }

  // ===== Cash-in laci =====
  async openSessions(a: Actor) {
    const rows = (await this.db.query<{ id: string }>(
      `SELECT s.id, s.opened_at AS "openedAt", s.opening_cash AS "openingCash", u.full_name AS "openedByName" FROM cash_sessions s JOIN users u ON u.id=s.opened_by WHERE s.store_id=$1 AND s.status='OPEN' ORDER BY s.opened_at`, [a.storeId])).rows;
    const { cashTotals } = await import('../../common/cash');
    return Promise.all(rows.map(async (r) => ({ ...r, expectedCash: (await cashTotals(this.db, r.id)).expected })));
  }

  async movements(a: Actor, sessionId?: string) {
    return (await this.db.query(`${MOVE_SQL} WHERE m.store_id=$1 AND ($2::uuid IS NULL OR m.cash_session_id=$2) ORDER BY m.created_at DESC LIMIT 200`, [a.storeId, sessionId ?? null])).rows;
  }

  /** Di atas batas nominal, user tanpa izin cash.approve tidak mencatat langsung: permintaannya masuk antrean persetujuan. */
  private async needsApproval(c: PoolClient, a: Actor, amount: number) {
    const lim = (await c.query<{ lim: number | null }>('SELECT cash_approval_limit AS lim FROM stores WHERE id=$1', [a.storeId])).rows[0]?.lim;
    return lim !== null && lim !== undefined && amount > lim && !hasPerm(a, 'cash.approve');
  }

  private static readonly REQ_SQL = `
    SELECT r.id, r.kind, r.amount, r.payload->>'description' AS description, r.payload->>'kind' AS "entryKind", r.status, r.reject_reason AS "rejectReason",
           r.requested_at AS "requestedAt", u.full_name AS "requestedByName", d.full_name AS "decidedByName", r.decided_at AS "decidedAt"
      FROM cash_approval_requests r JOIN users u ON u.id=r.requested_by LEFT JOIN users d ON d.id=r.decided_by`;

  /** Mengantre permintaan bila perlu. true = sudah diantre (jangan dicatat langsung). */
  private async queueIfNeeded(c: PoolClient, a: Actor, kind: 'MOVEMENT' | 'OUT', dto: MovementDto | CashOutDto) {
    const exist = (await c.query('SELECT 1 FROM cash_approval_requests WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
    if (exist) return true; // kirim ulang
    if (!(await this.needsApproval(c, a, dto.amount))) return false;
    const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 AND store_id=$2', [dto.cashSessionId, a.storeId])).rows[0];
    if (!s) throw notFound('Shift');
    if (s.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift sudah ditutup');
    await c.query('INSERT INTO cash_approval_requests(id, store_id, kind, amount, payload, requested_by) VALUES ($1,$2,$3,$4,$5,$6)', [dto.id, a.storeId, kind, dto.amount, JSON.stringify(dto), a.id]);
    await this.audit.log(a, a.storeId, 'cash.request.created', 'cash_request', dto.id, { kind, amount: dto.amount, entryKind: dto.kind }, c);
    return true;
  }

  async approvals(a: Actor, status?: string) {
    return (await this.db.query(`${CashflowService.REQ_SQL} WHERE r.store_id=$1 AND ($2::text IS NULL OR r.status=$2) ORDER BY r.requested_at DESC LIMIT 200`, [a.storeId, status ?? null])).rows;
  }

  async approve(a: Actor, id: string) {
    await this.db.tx(async (c) => {
      const r = (await c.query<{ kind: 'MOVEMENT' | 'OUT'; status: string; payload: unknown; requested_by: string }>(
        'SELECT kind, status, payload, requested_by FROM cash_approval_requests WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!r) throw notFound('Permintaan');
      if (r.status === 'APPROVED') return;
      if (r.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'Permintaan ini sudah diputuskan');
      // Dicatat atas nama pemohon; kegagalan (shift tutup, kas kurang) membatalkan seluruh persetujuan.
      if (r.kind === 'MOVEMENT') await this.insertMovement(c, a, r.payload as MovementDto, r.requested_by);
      else await this.insertCashOut(c, a, r.payload as CashOutDto, r.requested_by);
      await c.query(`UPDATE cash_approval_requests SET status='APPROVED', decided_by=$2, decided_at=now() WHERE id=$1`, [id, a.id]);
      await this.audit.log(a, a.storeId, 'cash.request.approved', 'cash_request', id, { kind: r.kind, amount: Number((r.payload as { amount: number }).amount), requestedBy: r.requested_by }, c);
    });
    return (await this.db.query(`${CashflowService.REQ_SQL} WHERE r.id=$1`, [id])).rows[0];
  }

  async rejectRequest(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const r = (await c.query<{ status: string; amount: number }>('SELECT status, amount FROM cash_approval_requests WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!r) throw notFound('Permintaan');
      if (r.status === 'REJECTED') return;
      if (r.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'Permintaan ini sudah diputuskan');
      await c.query(`UPDATE cash_approval_requests SET status='REJECTED', reject_reason=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      await this.audit.log(a, a.storeId, 'cash.request.rejected', 'cash_request', id, { reason: dto.reason, amount: r.amount }, c);
    });
    return (await this.db.query(`${CashflowService.REQ_SQL} WHERE r.id=$1`, [id])).rows[0];
  }

  async limit(a: Actor) { return { limit: (await this.db.query<{ lim: number | null }>('SELECT cash_approval_limit AS lim FROM stores WHERE id=$1', [a.storeId])).rows[0].lim }; }
  async setLimit(a: Actor, dto: LimitDto) {
    await this.db.tx(async (c) => {
      await c.query('UPDATE stores SET cash_approval_limit=$2 WHERE id=$1', [a.storeId, dto.limit]);
      await this.audit.log(a, a.storeId, 'cash.limit_changed', 'store', a.storeId, { limit: dto.limit }, c);
    });
    return { limit: dto.limit };
  }

  async createMovement(a: Actor, dto: MovementDto) {
    const queued = await this.db.tx(async (c) => {
      if (await this.queueIfNeeded(c, a, 'MOVEMENT', dto)) return true;
      await this.insertMovement(c, a, dto, a.id);
      return false;
    });
    if (queued) return (await this.db.query(`${CashflowService.REQ_SQL} WHERE r.id=$1 AND r.store_id=$2`, [dto.id, a.storeId])).rows[0];
    return (await this.db.query(`${MOVE_SQL} WHERE m.id=$1 AND m.store_id=$2`, [dto.id, a.storeId])).rows[0];
  }

  private async insertMovement(c: PoolClient, a: Actor, dto: MovementDto, createdBy: string) {
    {
      const prev = (await c.query<{ cash_session_id: string }>('SELECT cash_session_id FROM cash_movements WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) { if (prev.cash_session_id !== dto.cashSessionId) throw conflict('ID_CONFLICT', 'ID sudah dipakai'); return; } // kirim ulang
      const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 AND store_id=$2 FOR UPDATE', [dto.cashSessionId, a.storeId])).rows[0];
      if (!s) throw notFound('Shift');
      if (s.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift sudah ditutup; uang masuk tidak bisa dicatat');
      let bankEntryId: string | null = null;
      if (dto.kind === 'ATM_WITHDRAWAL') {
        if (!dto.bankAccountId) throw badRequest('BANK_ACCOUNT_REQUIRED', 'Pilih rekening yang ditarik untuk tarik tunai ATM');
        const today = await this.today(c, a.storeId);
        await this.lockAccount(c, a, dto.bankAccountId, today);
        bankEntryId = (await c.query<{ id: string }>(
          `INSERT INTO bank_entries(id, store_id, bank_account_id, entry_date, kind, direction, amount, description, reference, created_by)
           VALUES (gen_random_uuid(),$1,$2,$3,'ATM_WITHDRAWAL','OUT',$4,$5,$6,$7) RETURNING id`,
          [a.storeId, dto.bankAccountId, today, dto.amount, `Tarik tunai ATM: ${dto.description.trim()}`, dto.reference?.trim() || null, createdBy])).rows[0].id;
      } else if (dto.bankAccountId) throw badRequest('VALIDATION_ERROR', 'Rekening hanya untuk tarik tunai ATM');
      await c.query(
        `INSERT INTO cash_movements(id, store_id, cash_session_id, kind, amount, description, reference, bank_entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [dto.id, a.storeId, dto.cashSessionId, dto.kind, dto.amount, dto.description.trim(), dto.reference?.trim() || null, bankEntryId, createdBy]);
      await this.audit.log(a, a.storeId, 'cash.movement.created', 'cash_movement', dto.id, { kind: dto.kind, amount: dto.amount, cashSessionId: dto.cashSessionId, bankEntryId, ...(createdBy !== a.id ? { requestedBy: createdBy } : {}) }, c);
    }
  }

  // ===== Uang keluar laci: setor ke rekening / penarikan owner =====
  private static readonly OUT_SQL = `
    SELECT o.id, o.cash_session_id AS "cashSessionId", o.kind, o.amount, o.description, o.reference, o.status, o.void_reason AS "voidReason", o.bank_entry_id AS "bankEntryId",
           ba.name AS "bankAccountName", o.created_at AS "createdAt", u.full_name AS "createdByName"
      FROM cash_outs o JOIN users u ON u.id=o.created_by LEFT JOIN bank_entries be ON be.id=o.bank_entry_id LEFT JOIN bank_accounts ba ON ba.id=be.bank_account_id`;

  async cashOuts(a: Actor, sessionId?: string) {
    return (await this.db.query(`${CashflowService.OUT_SQL} WHERE o.store_id=$1 AND ($2::uuid IS NULL OR o.cash_session_id=$2) ORDER BY o.created_at DESC LIMIT 200`, [a.storeId, sessionId ?? null])).rows;
  }

  async createCashOut(a: Actor, dto: CashOutDto) {
    const queued = await this.db.tx(async (c) => {
      if (await this.queueIfNeeded(c, a, 'OUT', dto)) return true;
      await this.insertCashOut(c, a, dto, a.id);
      return false;
    });
    if (queued) return (await this.db.query(`${CashflowService.REQ_SQL} WHERE r.id=$1 AND r.store_id=$2`, [dto.id, a.storeId])).rows[0];
    return (await this.db.query(`${CashflowService.OUT_SQL} WHERE o.id=$1 AND o.store_id=$2`, [dto.id, a.storeId])).rows[0];
  }

  private async insertCashOut(c: PoolClient, a: Actor, dto: CashOutDto, createdBy: string) {
    {
      const prev = (await c.query<{ cash_session_id: string }>('SELECT cash_session_id FROM cash_outs WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) { if (prev.cash_session_id !== dto.cashSessionId) throw conflict('ID_CONFLICT', 'ID sudah dipakai'); return; } // kirim ulang
      const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 AND store_id=$2', [dto.cashSessionId, a.storeId])).rows[0];
      if (!s) throw notFound('Shift');
      await assertDrawerCash(c, dto.cashSessionId, dto.amount); // shift harus terbuka dan kas tidak boleh negatif
      let bankEntryId: string | null = null;
      if (dto.kind === 'BANK_DEPOSIT') {
        if (!dto.bankAccountId) throw badRequest('BANK_ACCOUNT_REQUIRED', 'Pilih rekening tujuan setoran');
        const today = await this.today(c, a.storeId);
        await this.lockAccount(c, a, dto.bankAccountId, today);
        bankEntryId = (await c.query<{ id: string }>(
          `INSERT INTO bank_entries(id, store_id, bank_account_id, entry_date, kind, direction, amount, description, reference, created_by)
           VALUES (gen_random_uuid(),$1,$2,$3,'CASH_DEPOSIT','IN',$4,$5,$6,$7) RETURNING id`,
          [a.storeId, dto.bankAccountId, today, dto.amount, `Setor tunai: ${dto.description.trim()}`, dto.reference?.trim() || null, createdBy])).rows[0].id;
      } else if (dto.bankAccountId) throw badRequest('VALIDATION_ERROR', 'Rekening hanya untuk setor tunai');
      await c.query(
        `INSERT INTO cash_outs(id, store_id, cash_session_id, kind, amount, description, reference, bank_entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [dto.id, a.storeId, dto.cashSessionId, dto.kind, dto.amount, dto.description.trim(), dto.reference?.trim() || null, bankEntryId, createdBy]);
      await this.audit.log(a, a.storeId, 'cash.out.created', 'cash_out', dto.id, { kind: dto.kind, amount: dto.amount, cashSessionId: dto.cashSessionId, bankEntryId, ...(createdBy !== a.id ? { requestedBy: createdBy } : {}) }, c);
    }
  }

  async voidCashOut(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const o = (await c.query<{ status: string; cash_session_id: string; amount: number; bank_entry_id: string | null }>(
        'SELECT status, cash_session_id, amount, bank_entry_id FROM cash_outs WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!o) throw notFound('Uang keluar laci');
      if (o.status === 'VOIDED') return;
      const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 FOR UPDATE', [o.cash_session_id])).rows[0];
      if (s?.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift terkait sudah ditutup; tidak bisa dibatalkan');
      await c.query(`UPDATE cash_outs SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      if (o.bank_entry_id) await c.query(`UPDATE bank_entries SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [o.bank_entry_id, `Setor tunai dibatalkan: ${dto.reason.trim()}`, a.id]);
      await this.audit.log(a, a.storeId, 'cash.out.voided', 'cash_out', id, { reason: dto.reason, amount: o.amount }, c);
    });
    return (await this.db.query(`${CashflowService.OUT_SQL} WHERE o.id=$1 AND o.store_id=$2`, [id, a.storeId])).rows[0];
  }

  async voidMovement(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const m = (await c.query<{ status: string; cash_session_id: string; amount: number; bank_entry_id: string | null }>(
        'SELECT status, cash_session_id, amount, bank_entry_id FROM cash_movements WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!m) throw notFound('Cash-in');
      if (m.status === 'VOIDED') return;
      await assertDrawerCash(c, m.cash_session_id, m.amount); // shift harus terbuka dan kas tidak boleh jadi negatif
      await c.query(`UPDATE cash_movements SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      if (m.bank_entry_id) await c.query(`UPDATE bank_entries SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [m.bank_entry_id, `Cash-in dibatalkan: ${dto.reason.trim()}`, a.id]);
      await this.audit.log(a, a.storeId, 'cash.movement.voided', 'cash_movement', id, { reason: dto.reason, amount: m.amount }, c);
    });
    return (await this.db.query(`${MOVE_SQL} WHERE m.id=$1 AND m.store_id=$2`, [id, a.storeId])).rows[0];
  }
}

@ApiTags('cash')
@Controller()
export class CashflowController {
  constructor(private readonly svc: CashflowService) {}

  @Get('bank/accounts') @RequirePermissions('bank.view')
  accounts(@CurrentActor() a: Actor) { return this.svc.accounts(a); }
  @Post('bank/accounts') @RequirePermissions('bank.manage')
  createAccount(@CurrentActor() a: Actor, @Body() dto: AccountDto) { return this.svc.createAccount(a, dto); }
  @Patch('bank/accounts/:id') @RequirePermissions('bank.manage')
  patchAccount(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchAccountDto) { return this.svc.patchAccount(a, id, dto); }
  @Get('bank/accounts/:id/reconciliations') @RequirePermissions('bank.view')
  recons(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.reconciliations(a, id); }
  @Post('bank/accounts/:id/reconcile') @HttpCode(200) @RequirePermissions('bank.manage')
  reconcile(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReconcileDto) { return this.svc.reconcile(a, id, dto); }

  @Post('bank/accounts/:id/import/preview') @HttpCode(200) @RequirePermissions('bank.manage')
  importPreview(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ImportDto) { return this.svc.importPreview(a, id, dto); }
  @Post('bank/accounts/:id/import') @HttpCode(200) @RequirePermissions('bank.manage')
  importRows(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ImportDto) { return this.svc.importRows(a, id, dto); }

  @Get('bank/entries') @RequirePermissions('bank.view')
  entries(@CurrentActor() a: Actor, @Query() q: ListEntriesQuery) { return this.svc.entries(a, q); }
  @Post('bank/entries') @HttpCode(200) @RequirePermissions('bank.manage')
  createEntry(@CurrentActor() a: Actor, @Body() dto: EntryDto) { return this.svc.createEntry(a, dto); }
  @Post('bank/entries/:id/void') @HttpCode(200) @RequirePermissions('bank.manage')
  voidEntry(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.voidEntry(a, id, dto); }

  @Get('cash/open-sessions') @RequirePermissions('cash.movement')
  openSessions(@CurrentActor() a: Actor) { return this.svc.openSessions(a); }
  @Get('cash/movements') @RequirePermissions('cash.movement')
  movements(@CurrentActor() a: Actor, @Query('sessionId') sessionId?: string) {
    if (sessionId !== undefined && !/^[0-9a-f-]{36}$/i.test(sessionId)) throw badRequest('VALIDATION_ERROR', 'sessionId tidak valid');
    return this.svc.movements(a, sessionId);
  }
  @Post('cash/movements') @HttpCode(200) @RequirePermissions('cash.movement')
  createMovement(@CurrentActor() a: Actor, @Body() dto: MovementDto) { return this.svc.createMovement(a, dto); }
  @Get('cash/settings') @RequirePermissions('cash.movement')
  limit(@CurrentActor() a: Actor) { return this.svc.limit(a); }
  @Post('cash/settings') @HttpCode(200) @RequirePermissions('cash.approve')
  setLimit(@CurrentActor() a: Actor, @Body() dto: LimitDto) { return this.svc.setLimit(a, dto); }
  @Get('cash/outs') @RequirePermissions('cash.movement')
  outs(@CurrentActor() a: Actor, @Query('sessionId') sessionId?: string) {
    if (sessionId !== undefined && !/^[0-9a-f-]{36}$/i.test(sessionId)) throw badRequest('VALIDATION_ERROR', 'sessionId tidak valid');
    return this.svc.cashOuts(a, sessionId);
  }
  @Post('cash/outs') @HttpCode(200) @RequirePermissions('cash.movement')
  createOut(@CurrentActor() a: Actor, @Body() dto: CashOutDto) { return this.svc.createCashOut(a, dto); }
  @Post('cash/outs/:id/void') @HttpCode(200) @RequirePermissions('cash.movement')
  voidOut(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.voidCashOut(a, id, dto); }
  @Get('cash/approvals') @RequirePermissions('cash.movement')
  approvals(@CurrentActor() a: Actor, @Query('status') status?: string) {
    if (status !== undefined && !['PENDING_APPROVAL', 'APPROVED', 'REJECTED'].includes(status)) throw badRequest('VALIDATION_ERROR', 'status tidak valid');
    return this.svc.approvals(a, status);
  }
  @Post('cash/approvals/:id/approve') @HttpCode(200) @RequirePermissions('cash.approve')
  approveReq(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.approve(a, id); }
  @Post('cash/approvals/:id/reject') @HttpCode(200) @RequirePermissions('cash.approve')
  rejectReq(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.rejectRequest(a, id, dto); }
  @Post('cash/movements/:id/void') @HttpCode(200) @RequirePermissions('cash.movement')
  voidMovement(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.voidMovement(a, id, dto); }
}

@Module({ controllers: [CashflowController], providers: [CashflowService], exports: [CashflowService] })
export class CashflowModule {}

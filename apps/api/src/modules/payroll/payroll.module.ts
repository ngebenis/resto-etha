import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { PoolClient } from 'pg';
import { AuditService } from '../../common/audit.service';
import { assertDrawerCash } from '../../common/cash';
import { isValidDate } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

/**
 * Aturan penggajian (dari owner):
 *  - Upah HARIAN: satu hari hadir = satu upah (snapshot dari data karyawan saat dicatat). Tidak hadir = tidak ada baris.
 *  - TIDAK ada uang lembur.
 *  - Bonus akhir pekan: setiap hari hadir pada Sabtu/Minggu (menurut zona waktu toko) mendapat `weekend_bonus` milik karyawan itu.
 *  - Bonus ekstra harian: opsional per hari hadir (dengan catatan).
 *  - Bonus per pekerjaan ekstra: catatan terpisah (deskripsi + nominal) untuk karyawan yang berhak.
 *  - Pembayaran harian: satu pembayaran melunasi semua item belum dibayar milik karyawan sampai tanggal tertentu.
 * Nominal tidak pernah di-seed; manajer mengisinya per karyawan.
 */
class EmployeeDto {
  @IsString() @MinLength(2) @MaxLength(100) fullName!: string;
  @IsOptional() @IsString() @MaxLength(60) position?: string;
  @Type(() => Number) @IsInt() @Min(0) dailyWage!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) weekendBonus?: number;
}
class PatchEmployeeDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) fullName?: string;
  @IsOptional() @IsString() @MaxLength(60) position?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dailyWage?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) weekendBonus?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
class AttendanceDto {
  @IsUUID() id!: string;
  @IsUUID() employeeId!: string;
  @IsOptional() @Matches(DATE) date?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dailyBonus?: number;
  @IsOptional() @IsString() @MaxLength(200) dailyBonusNote?: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
class PatchAttendanceDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dailyBonus?: number;
  @IsOptional() @IsString() @MaxLength(200) dailyBonusNote?: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
class ExtraDto {
  @IsUUID() id!: string;
  @IsUUID() employeeId!: string;
  @IsOptional() @Matches(DATE) date?: string;
  @IsString() @MinLength(3) @MaxLength(200) description!: string;
  @Type(() => Number) @IsInt() @Min(1) amount!: number;
}
class ReasonDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class PayoutDto {
  @IsUUID() id!: string;
  @IsUUID() employeeId!: string;
  /** Bayar semua item belum dibayar dengan tanggal kerja <= ini. Default hari ini. */
  @IsOptional() @Matches(DATE) upTo?: string;
  @IsIn(['CASH_DRAWER', 'OTHER']) source!: 'CASH_DRAWER' | 'OTHER';
}

const dateOk = (s: string | undefined) => (s && isValidDate(s) ? s : null);

@Injectable()
export class PayrollService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private async today(c: { query: DbService['query'] }, storeId: string) {
    return (await c.query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM stores WHERE id=$1`, [storeId])).rows[0].d;
  }
  private async workDate(c: PoolClient, a: Actor, date: string | undefined) {
    const today = await this.today(c, a.storeId);
    if (!date) return today;
    if (!isValidDate(date)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
    if (date > today) throw badRequest('DATE_IN_FUTURE', 'Tanggal tidak boleh di masa depan');
    return date;
  }

  // ---------- karyawan ----------
  listEmployees(a: Actor, all: boolean) {
    return this.db.query(
      `SELECT id, full_name AS "fullName", position, daily_wage AS "dailyWage", weekend_bonus AS "weekendBonus", is_active AS "isActive"
         FROM employees WHERE store_id=$1 AND ($2 OR is_active) ORDER BY is_active DESC, lower(full_name)`, [a.storeId, all]).then((r) => r.rows);
  }
  async createEmployee(a: Actor, dto: EmployeeDto) {
    try {
      return await this.db.tx(async (c) => {
        const e = (await c.query(
          `INSERT INTO employees(store_id, full_name, position, daily_wage, weekend_bonus) VALUES ($1,$2,$3,$4,$5)
           RETURNING id, full_name AS "fullName", position, daily_wage AS "dailyWage", weekend_bonus AS "weekendBonus", is_active AS "isActive"`,
          [a.storeId, dto.fullName.trim(), dto.position?.trim() || null, dto.dailyWage, dto.weekendBonus ?? 0])).rows[0];
        await this.audit.log(a, a.storeId, 'employee.created', 'employee', e.id, { dailyWage: dto.dailyWage, weekendBonus: dto.weekendBonus ?? 0 }, c);
        return e;
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('EMPLOYEE_EXISTS', 'Karyawan dengan nama ini sudah ada');
      throw e;
    }
  }
  async patchEmployee(a: Actor, id: string, dto: PatchEmployeeDto) {
    try {
      return await this.db.tx(async (c) => {
        const old = (await c.query<{ daily_wage: number; weekend_bonus: number }>('SELECT daily_wage, weekend_bonus FROM employees WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
        if (!old) throw notFound('Karyawan');
        const e = (await c.query(
          `UPDATE employees SET full_name=COALESCE($2,full_name), position=COALESCE($3,position), daily_wage=COALESCE($4,daily_wage),
                  weekend_bonus=COALESCE($5,weekend_bonus), is_active=COALESCE($6,is_active), updated_at=now() WHERE id=$1
           RETURNING id, full_name AS "fullName", position, daily_wage AS "dailyWage", weekend_bonus AS "weekendBonus", is_active AS "isActive"`,
          [id, dto.fullName?.trim() ?? null, dto.position?.trim() ?? null, dto.dailyWage ?? null, dto.weekendBonus ?? null, dto.isActive ?? null])).rows[0];
        // Perubahan upah hanya berlaku untuk hari yang dicatat setelahnya; hari yang sudah tercatat memakai snapshot-nya.
        await this.audit.log(a, a.storeId, 'employee.updated', 'employee', id, { ...dto, previousWage: old.daily_wage, previousWeekendBonus: old.weekend_bonus }, c);
        return e;
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('EMPLOYEE_EXISTS', 'Karyawan dengan nama ini sudah ada');
      throw e;
    }
  }

  // ---------- absensi ----------
  async recordAttendance(a: Actor, dto: AttendanceDto) {
    await this.db.tx(async (c) => {
      if ((await c.query('SELECT 1 FROM attendance_days WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0]) return; // kirim ulang
      const emp = (await c.query<{ daily_wage: number; weekend_bonus: number; is_active: boolean }>('SELECT daily_wage, weekend_bonus, is_active FROM employees WHERE id=$1 AND store_id=$2', [dto.employeeId, a.storeId])).rows[0];
      if (!emp) throw notFound('Karyawan');
      if (!emp.is_active) throw conflict('EMPLOYEE_INACTIVE', 'Karyawan nonaktif');
      const date = await this.workDate(c, a, dto.date);
      const bonus = dto.dailyBonus ?? 0;
      if (bonus > 0 && (dto.dailyBonusNote?.trim().length ?? 0) < 3) throw badRequest('VALIDATION_ERROR', 'Bonus harian wajib disertai catatan');
      const weekend = (await c.query<{ w: boolean }>('SELECT extract(isodow from $1::date) IN (6,7) AS w', [date])).rows[0].w;
      try {
        await c.query(
          `INSERT INTO attendance_days(id, store_id, employee_id, work_date, wage, weekend_bonus, daily_bonus, daily_bonus_note, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [dto.id, a.storeId, dto.employeeId, date, emp.daily_wage, weekend ? emp.weekend_bonus : 0, bonus, bonus > 0 ? dto.dailyBonusNote!.trim() : null, dto.note?.trim() || null, a.id]);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('ALREADY_RECORDED', 'Kehadiran karyawan ini pada tanggal tersebut sudah tercatat');
        throw e;
      }
      await this.audit.log(a, a.storeId, 'attendance.recorded', 'attendance', dto.id, { employeeId: dto.employeeId, date, wage: emp.daily_wage, weekendBonus: weekend ? emp.weekend_bonus : 0, dailyBonus: bonus }, c);
    });
    return this.getAttendance(a, dto.id);
  }
  private async getAttendance(a: Actor, id: string) {
    const r = (await this.db.query(`${ATT_SQL} WHERE d.id=$1 AND d.store_id=$2`, [id, a.storeId])).rows[0];
    if (!r) throw notFound('Absensi');
    return r;
  }
  private async lockAtt(c: PoolClient, a: Actor, id: string) {
    const r = (await c.query<{ status: string; payout_id: string | null }>('SELECT status, payout_id FROM attendance_days WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!r) throw notFound('Absensi');
    if (r.payout_id) throw conflict('ALREADY_PAID', 'Hari ini sudah dibayar; batalkan pembayarannya terlebih dahulu');
    if (r.status !== 'ACTIVE') throw conflict('CANCELLED', 'Catatan absensi sudah dibatalkan');
    return r;
  }
  async patchAttendance(a: Actor, id: string, dto: PatchAttendanceDto) {
    await this.db.tx(async (c) => {
      await this.lockAtt(c, a, id);
      const cur = (await c.query<{ daily_bonus: number; daily_bonus_note: string | null }>('SELECT daily_bonus, daily_bonus_note FROM attendance_days WHERE id=$1', [id])).rows[0];
      const bonus = dto.dailyBonus ?? cur.daily_bonus;
      const note = dto.dailyBonusNote !== undefined ? dto.dailyBonusNote.trim() : cur.daily_bonus_note;
      if (bonus > 0 && (note?.length ?? 0) < 3) throw badRequest('VALIDATION_ERROR', 'Bonus harian wajib disertai catatan');
      await c.query('UPDATE attendance_days SET daily_bonus=$2, daily_bonus_note=$3, note=COALESCE($4,note) WHERE id=$1', [id, bonus, bonus > 0 ? note : null, dto.note?.trim() ?? null]);
      await this.audit.log(a, a.storeId, 'attendance.updated', 'attendance', id, { previousDailyBonus: cur.daily_bonus, dailyBonus: bonus }, c);
    });
    return this.getAttendance(a, id);
  }
  async cancelAttendance(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const r = (await c.query<{ status: string; payout_id: string | null }>('SELECT status, payout_id FROM attendance_days WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!r) throw notFound('Absensi');
      if (r.status === 'CANCELLED') return;
      if (r.payout_id) throw conflict('ALREADY_PAID', 'Hari ini sudah dibayar; batalkan pembayarannya terlebih dahulu');
      await c.query(`UPDATE attendance_days SET status='CANCELLED', cancel_reason=$2 WHERE id=$1`, [id, dto.reason.trim()]);
      await this.audit.log(a, a.storeId, 'attendance.cancelled', 'attendance', id, { reason: dto.reason }, c);
    });
    return this.getAttendance(a, id);
  }
  listAttendance(a: Actor, from?: string, to?: string, employeeId?: string) {
    return this.db.query(
      `${ATT_SQL} WHERE d.store_id=$1 AND ($2::date IS NULL OR d.work_date >= $2) AND ($3::date IS NULL OR d.work_date <= $3) AND ($4::uuid IS NULL OR d.employee_id=$4)
        ORDER BY d.work_date DESC, e.full_name LIMIT 500`, [a.storeId, dateOk(from), dateOk(to), employeeId && /^[0-9a-f-]{36}$/i.test(employeeId) ? employeeId : null]).then((r) => r.rows);
  }

  // ---------- bonus pekerjaan ekstra ----------
  async createExtra(a: Actor, dto: ExtraDto) {
    await this.db.tx(async (c) => {
      if ((await c.query('SELECT 1 FROM extra_job_bonuses WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0]) return;
      const emp = (await c.query<{ is_active: boolean }>('SELECT is_active FROM employees WHERE id=$1 AND store_id=$2', [dto.employeeId, a.storeId])).rows[0];
      if (!emp) throw notFound('Karyawan');
      if (!emp.is_active) throw conflict('EMPLOYEE_INACTIVE', 'Karyawan nonaktif');
      const date = await this.workDate(c, a, dto.date);
      await c.query('INSERT INTO extra_job_bonuses(id, store_id, employee_id, work_date, description, amount, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [dto.id, a.storeId, dto.employeeId, date, dto.description.trim(), dto.amount, a.id]);
      await this.audit.log(a, a.storeId, 'extra_bonus.created', 'extra_bonus', dto.id, { employeeId: dto.employeeId, date, amount: dto.amount }, c);
    });
    return (await this.db.query(`${EXTRA_SQL} WHERE x.id=$1`, [dto.id])).rows[0];
  }
  async cancelExtra(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const r = (await c.query<{ status: string; payout_id: string | null }>('SELECT status, payout_id FROM extra_job_bonuses WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!r) throw notFound('Bonus');
      if (r.status === 'CANCELLED') return;
      if (r.payout_id) throw conflict('ALREADY_PAID', 'Bonus sudah dibayar; batalkan pembayarannya terlebih dahulu');
      await c.query(`UPDATE extra_job_bonuses SET status='CANCELLED', cancel_reason=$2 WHERE id=$1`, [id, dto.reason.trim()]);
      await this.audit.log(a, a.storeId, 'extra_bonus.cancelled', 'extra_bonus', id, { reason: dto.reason }, c);
    });
    return (await this.db.query(`${EXTRA_SQL} WHERE x.id=$1`, [id])).rows[0];
  }
  listExtra(a: Actor, from?: string, to?: string) {
    return this.db.query(`${EXTRA_SQL} WHERE x.store_id=$1 AND ($2::date IS NULL OR x.work_date >= $2) AND ($3::date IS NULL OR x.work_date <= $3) ORDER BY x.work_date DESC, e.full_name LIMIT 500`,
      [a.storeId, dateOk(from), dateOk(to)]).then((r) => r.rows);
  }

  // ---------- pembayaran ----------
  /** Ringkasan upah belum dibayar per karyawan sampai tanggal tertentu. */
  async due(a: Actor, upTo?: string) {
    const today = await this.today(this.db, a.storeId);
    const d = dateOk(upTo) ?? today;
    const rows = (await this.db.query(
      `SELECT e.id AS "employeeId", e.full_name AS "fullName",
              COALESCE(att.days,0)::int AS days, COALESCE(att.wage,0) AS wage, COALESCE(att.weekend,0) AS weekend, COALESCE(att.bonus,0) AS "dailyBonus", COALESCE(x.amount,0) AS extra,
              COALESCE(att.wage,0)+COALESCE(att.weekend,0)+COALESCE(att.bonus,0)+COALESCE(x.amount,0) AS total
         FROM employees e
         LEFT JOIN LATERAL (SELECT count(*) days, sum(wage) wage, sum(weekend_bonus) weekend, sum(daily_bonus) bonus FROM attendance_days WHERE employee_id=e.id AND status='ACTIVE' AND payout_id IS NULL AND work_date <= $2) att ON true
         LEFT JOIN LATERAL (SELECT sum(amount) amount FROM extra_job_bonuses WHERE employee_id=e.id AND status='ACTIVE' AND payout_id IS NULL AND work_date <= $2) x ON true
        WHERE e.store_id=$1 AND (COALESCE(att.days,0) > 0 OR COALESCE(x.amount,0) > 0) ORDER BY e.full_name`, [a.storeId, d])).rows as { total: number }[];
    return { upTo: d, rows, total: rows.reduce((s, r) => s + Number(r.total), 0) };
  }

  async pay(a: Actor, dto: PayoutDto) {
    await this.db.tx(async (c) => {
      const prev = (await c.query<{ employee_id: string }>('SELECT employee_id FROM payroll_payouts WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) {
        if (prev.employee_id !== dto.employeeId) throw conflict('ID_CONFLICT', 'ID pembayaran sudah dipakai karyawan lain');
        return; // kirim ulang
      }
      const emp = (await c.query('SELECT id FROM employees WHERE id=$1 AND store_id=$2 FOR UPDATE', [dto.employeeId, a.storeId])).rows[0];
      if (!emp) throw notFound('Karyawan');
      const today = await this.today(c, a.storeId);
      const upTo = dto.upTo ?? today;
      if (!isValidDate(upTo)) throw badRequest('VALIDATION_ERROR', 'Tanggal tidak valid');
      if (upTo > today) throw badRequest('DATE_IN_FUTURE', 'Tanggal tidak boleh di masa depan');
      const att = (await c.query<{ n: number; wage: number; weekend: number; bonus: number }>(
        `SELECT count(*)::int n, COALESCE(sum(wage),0) wage, COALESCE(sum(weekend_bonus),0) weekend, COALESCE(sum(daily_bonus),0) bonus
           FROM attendance_days WHERE employee_id=$1 AND status='ACTIVE' AND payout_id IS NULL AND work_date <= $2`, [dto.employeeId, upTo])).rows[0];
      const ex = (await c.query<{ n: number; amount: number }>(
        `SELECT count(*)::int n, COALESCE(sum(amount),0) amount FROM extra_job_bonuses WHERE employee_id=$1 AND status='ACTIVE' AND payout_id IS NULL AND work_date <= $2`, [dto.employeeId, upTo])).rows[0];
      const amount = Number(att.wage) + Number(att.weekend) + Number(att.bonus) + Number(ex.amount);
      if (att.n + ex.n === 0 || amount <= 0) throw conflict('NOTHING_TO_PAY', 'Tidak ada upah/bonus belum dibayar sampai tanggal tersebut');
      let sessionId: string | null = null;
      if (dto.source === 'CASH_DRAWER') {
        const s = (await c.query<{ id: string }>(`SELECT id FROM cash_sessions WHERE store_id=$1 AND opened_by=$2 AND status='OPEN'`, [a.storeId, a.id])).rows[0];
        if (!s) throw conflict('NO_OPEN_SHIFT', 'Buka shift terlebih dahulu untuk membayar dari kas laci');
        sessionId = s.id;
        await assertDrawerCash(c, sessionId, amount);
      }
      await c.query(
        `INSERT INTO payroll_payouts(id, store_id, employee_id, paid_date, up_to_date, wage_total, weekend_total, daily_bonus_total, extra_total, amount, source, cash_session_id, paid_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [dto.id, a.storeId, dto.employeeId, today, upTo, att.wage, att.weekend, att.bonus, ex.amount, amount, dto.source, sessionId, a.id]);
      await c.query(`UPDATE attendance_days SET payout_id=$1 WHERE employee_id=$2 AND status='ACTIVE' AND payout_id IS NULL AND work_date <= $3`, [dto.id, dto.employeeId, upTo]);
      await c.query(`UPDATE extra_job_bonuses SET payout_id=$1 WHERE employee_id=$2 AND status='ACTIVE' AND payout_id IS NULL AND work_date <= $3`, [dto.id, dto.employeeId, upTo]);
      await this.audit.log(a, a.storeId, 'payroll.paid', 'payroll_payout', dto.id, { employeeId: dto.employeeId, amount, upTo, days: att.n, extraItems: ex.n, source: dto.source }, c);
    });
    return this.getPayout(a, dto.id);
  }
  private async getPayout(a: Actor, id: string) {
    const r = (await this.db.query(`${PAYOUT_SQL} WHERE p.id=$1 AND p.store_id=$2`, [id, a.storeId])).rows[0];
    if (!r) throw notFound('Pembayaran');
    return r;
  }
  async voidPayout(a: Actor, id: string, dto: ReasonDto) {
    await this.db.tx(async (c) => {
      const p = (await c.query<{ status: string; source: string; cash_session_id: string | null; amount: number }>('SELECT status, source, cash_session_id, amount FROM payroll_payouts WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!p) throw notFound('Pembayaran');
      if (p.status === 'VOIDED') return;
      if (p.source === 'CASH_DRAWER') {
        const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 FOR UPDATE', [p.cash_session_id])).rows[0];
        if (s?.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift terkait sudah ditutup; angka tutup kas tidak boleh berubah');
      }
      await c.query(`UPDATE payroll_payouts SET status='VOIDED', void_reason=$2, voided_by=$3, voided_at=now() WHERE id=$1`, [id, dto.reason.trim(), a.id]);
      await c.query('UPDATE attendance_days SET payout_id=NULL WHERE payout_id=$1', [id]);
      await c.query('UPDATE extra_job_bonuses SET payout_id=NULL WHERE payout_id=$1', [id]);
      await this.audit.log(a, a.storeId, 'payroll.voided', 'payroll_payout', id, { amount: p.amount, reason: dto.reason }, c);
    });
    return this.getPayout(a, id);
  }
  listPayouts(a: Actor, from?: string, to?: string) {
    return this.db.query(`${PAYOUT_SQL} WHERE p.store_id=$1 AND ($2::date IS NULL OR p.paid_date >= $2) AND ($3::date IS NULL OR p.paid_date <= $3) ORDER BY p.created_at DESC LIMIT 300`,
      [a.storeId, dateOk(from), dateOk(to)]).then((r) => r.rows);
  }
}

const ATT_SQL = `
  SELECT d.id, d.employee_id AS "employeeId", e.full_name AS "employeeName", d.work_date::text AS date, d.wage, d.weekend_bonus AS "weekendBonus",
         d.daily_bonus AS "dailyBonus", d.daily_bonus_note AS "dailyBonusNote", d.note, d.status, d.cancel_reason AS "cancelReason", d.payout_id AS "payoutId",
         (d.wage + d.weekend_bonus + d.daily_bonus) AS total
    FROM attendance_days d JOIN employees e ON e.id=d.employee_id`;
const EXTRA_SQL = `
  SELECT x.id, x.employee_id AS "employeeId", e.full_name AS "employeeName", x.work_date::text AS date, x.description, x.amount, x.status, x.cancel_reason AS "cancelReason", x.payout_id AS "payoutId"
    FROM extra_job_bonuses x JOIN employees e ON e.id=x.employee_id`;
const PAYOUT_SQL = `
  SELECT p.id, p.employee_id AS "employeeId", e.full_name AS "employeeName", p.paid_date::text AS "paidDate", p.up_to_date::text AS "upTo", p.wage_total AS "wageTotal",
         p.weekend_total AS "weekendTotal", p.daily_bonus_total AS "dailyBonusTotal", p.extra_total AS "extraTotal", p.amount, p.source, p.status, p.void_reason AS "voidReason",
         u.full_name AS "paidByName", p.created_at AS "createdAt"
    FROM payroll_payouts p JOIN employees e ON e.id=p.employee_id JOIN users u ON u.id=p.paid_by`;

@Controller()
export class PayrollController {
  constructor(private readonly svc: PayrollService) {}
  @Get('employees') @RequirePermissions('hr.view')
  employees(@CurrentActor() a: Actor, @Query('all') all?: string) { return this.svc.listEmployees(a, all === 'true'); }
  @Post('employees') @HttpCode(200) @RequirePermissions('hr.manage')
  createEmployee(@CurrentActor() a: Actor, @Body() dto: EmployeeDto) { return this.svc.createEmployee(a, dto); }
  @Patch('employees/:id') @RequirePermissions('hr.manage')
  patchEmployee(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchEmployeeDto) { return this.svc.patchEmployee(a, id, dto); }

  @Get('attendance') @RequirePermissions('hr.view')
  attendance(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string, @Query('employeeId') e?: string) { return this.svc.listAttendance(a, f, t, e); }
  @Post('attendance') @HttpCode(200) @RequirePermissions('hr.manage')
  record(@CurrentActor() a: Actor, @Body() dto: AttendanceDto) { return this.svc.recordAttendance(a, dto); }
  @Patch('attendance/:id') @RequirePermissions('hr.manage')
  patchAtt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchAttendanceDto) { return this.svc.patchAttendance(a, id, dto); }
  @Post('attendance/:id/cancel') @HttpCode(200) @RequirePermissions('hr.manage')
  cancelAtt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.cancelAttendance(a, id, dto); }

  @Get('extra-bonuses') @RequirePermissions('hr.view')
  extra(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.listExtra(a, f, t); }
  @Post('extra-bonuses') @HttpCode(200) @RequirePermissions('hr.manage')
  createExtra(@CurrentActor() a: Actor, @Body() dto: ExtraDto) { return this.svc.createExtra(a, dto); }
  @Post('extra-bonuses/:id/cancel') @HttpCode(200) @RequirePermissions('hr.manage')
  cancelExtra(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.cancelExtra(a, id, dto); }

  @Get('payroll/due') @RequirePermissions('hr.view')
  due(@CurrentActor() a: Actor, @Query('upTo') upTo?: string) { return this.svc.due(a, upTo); }
  @Get('payroll/payouts') @RequirePermissions('hr.view')
  payouts(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.listPayouts(a, f, t); }
  @Post('payroll/payouts') @HttpCode(200) @RequirePermissions('payroll.pay')
  pay(@CurrentActor() a: Actor, @Body() dto: PayoutDto) { return this.svc.pay(a, dto); }
  @Post('payroll/payouts/:id/void') @HttpCode(200) @RequirePermissions('payroll.pay')
  void_(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) { return this.svc.voidPayout(a, id, dto); }
}

@Module({ controllers: [PayrollController], providers: [PayrollService] })
export class PayrollModule {}

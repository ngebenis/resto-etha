import { Body, Controller, Get, Query, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, Max, Min, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { PERMISSIONS } from '@resto/shared';
import { PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import { AuditService } from '../../common/audit.service';
import { AppError, badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

class ChangePasswordDto {
  @IsString() @MinLength(1) @MaxLength(128) currentPassword!: string;
  @IsString() @MinLength(8) @MaxLength(128) newPassword!: string;
}
class ResetPasswordDto {
  @IsString() @MinLength(8) @MaxLength(128) newPassword!: string;
}

class CreateUserDto {
  @Matches(/^[a-z0-9._-]{3,40}$/) username!: string;
  @IsString() @MinLength(2) @MaxLength(100) fullName!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) roleCodes!: string[];
}
class PatchUserDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) fullName?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) roleCodes?: string[];
}
class CreateRoleDto {
  @Matches(/^[A-Z][A-Z0-9_]{2,30}$/) code!: string;
  @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsArray() @ArrayMaxSize(60) @IsIn([...PERMISSIONS], { each: true }) permissions!: string[];
}
class SetPermissionsDto {
  @IsArray() @ArrayMaxSize(60) @IsIn([...PERMISSIONS], { each: true }) permissions!: string[];
}

const checkStrength = (pw: string, username?: string) => {
  if (username && pw.toLowerCase().includes(username.toLowerCase())) throw badRequest('WEAK_PASSWORD', 'Password tidak boleh memuat username');
  if (/^(.)\1+$/.test(pw) || ['12345678', 'password', 'demo123'].includes(pw.toLowerCase())) throw badRequest('WEAK_PASSWORD', 'Password terlalu mudah ditebak');
};

@Injectable()
export class AdminService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  /** Ganti password sendiri; semua sesi (refresh token) dicabut, perangkat harus login ulang. */
  async changePassword(a: Actor, dto: ChangePasswordDto) {
    const row = (await this.db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id=$1', [a.id])).rows[0];
    if (!row || !(await bcrypt.compare(dto.currentPassword, row.password_hash))) throw new AppError('INVALID_CREDENTIALS', 'Password saat ini salah', 400);
    checkStrength(dto.newPassword, a.username);
    const hash = await bcrypt.hash(dto.newPassword, 12);
    await this.db.tx(async (c) => {
      await c.query('UPDATE users SET password_hash=$2, failed_login_count=0, locked_until=NULL, updated_at=now() WHERE id=$1', [a.id, hash]);
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [a.id]);
      await this.audit.log(a, a.storeId, 'user.password_changed', 'user', a.id, {}, c);
    });
    return { changed: true };
  }

  /** Aktor hanya boleh memberi role yang izinnya tidak melebihi izin miliknya sendiri (cegah eskalasi hak). */
  private async resolveRoles(c: PoolClient, a: Actor, codes: string[]) {
    const uniq = [...new Set(codes)];
    const rows = (await c.query<{ id: string; code: string; perms: string[] }>(
      `SELECT r.id, r.code, COALESCE(array_agg(rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') perms
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id=r.id WHERE r.store_id=$1 AND r.code = ANY($2) GROUP BY r.id`, [a.storeId, uniq])).rows;
    if (rows.length !== uniq.length) throw badRequest('ROLE_INVALID', 'Ada role yang tidak dikenal');
    for (const r of rows) if (r.perms.some((p) => !a.permissions.includes(p as never))) throw new AppError('FORBIDDEN_ROLE', `Anda tidak boleh memberi role ${r.code} (izinnya melebihi izin Anda)`, 403);
    return rows;
  }
  /** Setelah perubahan, harus tersisa pengguna aktif yang memegang izin kunci. */
  private async assertAdminsRemain(c: PoolClient, storeId: string) {
    for (const perm of ['user.manage', 'role.manage']) {
      const n = (await c.query<{ n: number }>(
        `SELECT count(DISTINCT u.id)::int n FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN role_permissions rp ON rp.role_id=ur.role_id
          WHERE u.store_id=$1 AND u.is_active AND rp.permission_code=$2`, [storeId, perm])).rows[0].n;
      if (n === 0) throw conflict('LAST_ADMIN', `Minimal harus ada satu pengguna aktif dengan izin ${perm}`);
    }
  }
  async createUser(a: Actor, dto: CreateUserDto) {
    checkStrength(dto.password, dto.username);
    if (dto.roleCodes.length === 0) throw badRequest('ROLE_INVALID', 'Pilih minimal satu role');
    const hash = await bcrypt.hash(dto.password, 12);
    return this.db.tx(async (c) => {
      const roles = await this.resolveRoles(c, a, dto.roleCodes);
      let id: string;
      try {
        id = (await c.query<{ id: string }>('INSERT INTO users(store_id, username, full_name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id', [a.storeId, dto.username, dto.fullName.trim(), hash])).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('USER_EXISTS', 'Username sudah dipakai');
        throw e;
      }
      for (const r of roles) await c.query('INSERT INTO user_roles(user_id, role_id) VALUES ($1,$2)', [id, r.id]);
      await this.audit.log(a, a.storeId, 'user.created', 'user', id, { username: dto.username, roles: roles.map((r) => r.code) }, c);
      return { id, username: dto.username, fullName: dto.fullName.trim(), roles: roles.map((r) => r.code) };
    });
  }
  async patchUser(a: Actor, id: string, dto: PatchUserDto) {
    return this.db.tx(async (c) => {
      const u = await this.target(c, a, id);
      if (dto.fullName !== undefined) await c.query('UPDATE users SET full_name=$2, updated_at=now() WHERE id=$1', [id, dto.fullName.trim()]);
      const want = dto.roleCodes;
      if (want) {
        if (want.length === 0) throw badRequest('ROLE_INVALID', 'Pilih minimal satu role');
        const before = (await c.query<{ code: string }>('SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1', [id])).rows.map((r) => r.code);
        const roles = await this.resolveRoles(c, a, want);
        // role lama yang izinnya melebihi aktor hanya boleh dipertahankan, tidak boleh dicabut diam-diam oleh aktor yang lebih rendah
        const oldHigh = (await c.query<{ code: string }>(
          `SELECT DISTINCT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN role_permissions rp ON rp.role_id=r.id
            WHERE ur.user_id=$1 AND rp.permission_code <> ALL($2)`, [id, a.permissions])).rows.map((r) => r.code);
        if (oldHigh.some((code) => !want.includes(code))) throw new AppError('FORBIDDEN_ROLE', 'Anda tidak boleh mencabut role yang izinnya melebihi izin Anda', 403);
        await c.query('DELETE FROM user_roles WHERE user_id=$1', [id]);
        for (const r of roles) await c.query('INSERT INTO user_roles(user_id, role_id) VALUES ($1,$2)', [id, r.id]);
        await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
        await this.assertAdminsRemain(c, a.storeId);
        await this.audit.log(a, a.storeId, 'user.roles_changed', 'user', id, { username: u.username, from: before, to: roles.map((r) => r.code) }, c);
      }
      if (dto.fullName !== undefined) await this.audit.log(a, a.storeId, 'user.updated', 'user', id, { fullName: dto.fullName }, c);
      return { id };
    });
  }

  // ---------- role & izin ----------
  async listPermissions() { return [...PERMISSIONS]; }
  async listRoles(a: Actor) {
    return (await this.db.query(
      `SELECT r.id, r.code, r.name, r.is_system AS "isSystem",
              COALESCE(array_agg(DISTINCT rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions,
              (SELECT count(*)::int FROM user_roles ur WHERE ur.role_id=r.id) AS "userCount"
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id=r.id WHERE r.store_id=$1 GROUP BY r.id ORDER BY r.is_system DESC, r.code`, [a.storeId])).rows;
  }
  private assertGrantable(a: Actor, perms: string[]) {
    const over = perms.filter((p) => !a.permissions.includes(p as never));
    if (over.length) throw new AppError('FORBIDDEN_ROLE', `Anda tidak boleh memberi izin yang tidak Anda miliki: ${over.join(', ')}`, 403);
  }
  async createRole(a: Actor, dto: CreateRoleDto) {
    const perms = [...new Set(dto.permissions)];
    this.assertGrantable(a, perms);
    return this.db.tx(async (c) => {
      let id: string;
      try {
        id = (await c.query<{ id: string }>('INSERT INTO roles(store_id, code, name, is_system) VALUES ($1,$2,$3,false) RETURNING id', [a.storeId, dto.code, dto.name.trim()])).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('ROLE_EXISTS', 'Kode role sudah dipakai');
        throw e;
      }
      for (const p of perms) await c.query('INSERT INTO role_permissions(role_id, permission_code) VALUES ($1,$2)', [id, p]);
      await this.audit.log(a, a.storeId, 'role.created', 'role', id, { code: dto.code, permissions: perms }, c);
      return { id, code: dto.code, name: dto.name.trim(), permissions: perms };
    });
  }
  async setRolePermissions(a: Actor, id: string, dto: SetPermissionsDto) {
    const perms = [...new Set(dto.permissions)];
    return this.db.tx(async (c) => {
      const role = (await c.query<{ code: string }>('SELECT code FROM roles WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!role) throw notFound('Role');
      const old = (await c.query<{ permission_code: string }>('SELECT permission_code FROM role_permissions WHERE role_id=$1', [id])).rows.map((r) => r.permission_code);
      // hanya selisih yang perlu izin aktor: menambah izin yang tidak dimiliki / mencabut izin yang tidak dimiliki ditolak
      this.assertGrantable(a, [...perms.filter((p) => !old.includes(p)), ...old.filter((p) => !perms.includes(p))]);
      await c.query('DELETE FROM role_permissions WHERE role_id=$1', [id]);
      for (const p of perms) await c.query('INSERT INTO role_permissions(role_id, permission_code) VALUES ($1,$2)', [id, p]);
      await this.assertAdminsRemain(c, a.storeId);
      await this.audit.log(a, a.storeId, 'role.permissions_changed', 'role', id, { code: role.code, added: perms.filter((p) => !old.includes(p)), removed: old.filter((p) => !perms.includes(p)) }, c);
      return { id, code: role.code, permissions: perms };
    });
  }

  async listUsers(a: Actor) {
    return (await this.db.query(
      `SELECT u.id, u.username, u.full_name AS "fullName", u.is_active AS "isActive", (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked,
              COALESCE(array_agg(r.code ORDER BY r.code) FILTER (WHERE r.code IS NOT NULL), '{}') AS roles
         FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN roles r ON r.id=ur.role_id WHERE u.store_id=$1 GROUP BY u.id ORDER BY u.username`, [a.storeId])).rows;
  }

  private async target(c: { query: DbService['query'] }, a: Actor, id: string) {
    const u = (await c.query<{ id: string; username: string; is_active: boolean }>('SELECT id, username, is_active FROM users WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
    if (!u) throw notFound('Pengguna');
    return u;
  }

  /** Reset oleh admin: password sementara diberikan lewat kanal aman; semua sesi target dicabut. */
  async resetPassword(a: Actor, id: string, dto: ResetPasswordDto) {
    const hash = await bcrypt.hash(dto.newPassword, 12);
    await this.db.tx(async (c) => {
      const u = await this.target(c, a, id);
      checkStrength(dto.newPassword, u.username);
      await c.query('UPDATE users SET password_hash=$2, failed_login_count=0, locked_until=NULL, updated_at=now() WHERE id=$1', [id, hash]);
      await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      await this.audit.log(a, a.storeId, 'user.password_reset', 'user', id, { username: u.username }, c);
    });
    return { reset: true };
  }

  async setActive(a: Actor, id: string, active: boolean) {
    await this.db.tx(async (c) => {
      const u = await this.target(c, a, id);
      if (!active) {
        if (id === a.id) throw conflict('CANNOT_DEACTIVATE_SELF', 'Tidak bisa menonaktifkan akun sendiri');
        // Selalu sisakan minimal satu pengguna aktif yang bisa mengelola pengguna.
        const others = (await c.query<{ n: number }>(
          `SELECT count(DISTINCT u.id)::int n FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN role_permissions rp ON rp.role_id=ur.role_id
            WHERE u.store_id=$1 AND u.is_active AND u.id<>$2 AND rp.permission_code='user.manage'`, [a.storeId, id])).rows[0].n;
        if (others === 0) throw conflict('LAST_ADMIN', 'Minimal harus ada satu pengguna aktif yang dapat mengelola pengguna');
      }
      await c.query('UPDATE users SET is_active=$2, updated_at=now() WHERE id=$1', [id, active]);
      if (!active) await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      await this.audit.log(a, a.storeId, active ? 'user.activated' : 'user.deactivated', 'user', id, { username: u.username }, c);
    });
    return { id, isActive: active };
  }

  async listDevices(a: Actor) {
    return (await this.db.query(
      `SELECT id, name, kind, is_active AS "isActive", last_seen_at AS "lastSeenAt", created_at AS "createdAt" FROM devices WHERE store_id=$1 ORDER BY created_at`, [a.storeId])).rows;
  }

  /** Cabut perangkat: tidak bisa login, token akses lama ditolak di request berikutnya, refresh token dicabut. */
  async setDeviceActive(a: Actor, id: string, active: boolean) {
    await this.db.tx(async (c) => {
      const d = (await c.query('SELECT id FROM devices WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!d) throw notFound('Perangkat');
      await c.query('UPDATE devices SET is_active=$2 WHERE id=$1', [id, active]);
      if (!active) await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE device_id=$1 AND revoked_at IS NULL', [id]);
      await this.audit.log(a, a.storeId, active ? 'device.restored' : 'device.revoked', 'device', id, {}, c);
    });
    return { id, isActive: active };
  }
}

@Controller()
export class AdminController {
  constructor(private readonly svc: AdminService) {}
  @Post('auth/change-password') @HttpCode(200)
  change(@CurrentActor() a: Actor, @Body() dto: ChangePasswordDto) { return this.svc.changePassword(a, dto); }

  @Get('users') @RequirePermissions('user.manage')
  users(@CurrentActor() a: Actor) { return this.svc.listUsers(a); }
  @Post('users') @HttpCode(200) @RequirePermissions('user.manage')
  createUser(@CurrentActor() a: Actor, @Body() dto: CreateUserDto) { return this.svc.createUser(a, dto); }
  @Patch('users/:id') @RequirePermissions('user.manage')
  patchUser(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchUserDto) { return this.svc.patchUser(a, id, dto); }
  @Get('permissions') @RequirePermissions('role.manage')
  permissions() { return this.svc.listPermissions(); }
  @Get('roles') @RequirePermissions('role.manage')
  roles(@CurrentActor() a: Actor) { return this.svc.listRoles(a); }
  @Post('roles') @HttpCode(200) @RequirePermissions('role.manage')
  createRole(@CurrentActor() a: Actor, @Body() dto: CreateRoleDto) { return this.svc.createRole(a, dto); }
  @Put('roles/:id/permissions') @RequirePermissions('role.manage')
  setPerms(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetPermissionsDto) { return this.svc.setRolePermissions(a, id, dto); }
  @Post('users/:id/reset-password') @HttpCode(200) @RequirePermissions('user.manage')
  reset(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResetPasswordDto) { return this.svc.resetPassword(a, id, dto); }
  @Post('users/:id/deactivate') @HttpCode(200) @RequirePermissions('user.manage')
  deactivate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setActive(a, id, false); }
  @Post('users/:id/activate') @HttpCode(200) @RequirePermissions('user.manage')
  activate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setActive(a, id, true); }

  @Get('devices') @RequirePermissions('device.manage')
  devices(@CurrentActor() a: Actor) { return this.svc.listDevices(a); }
  @Post('devices/:id/revoke') @HttpCode(200) @RequirePermissions('device.manage')
  revoke(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setDeviceActive(a, id, false); }
  @Post('devices/:id/restore') @HttpCode(200) @RequirePermissions('device.manage')
  restore(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setDeviceActive(a, id, true); }
}

class AuditQuery {
  @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @IsOptional() @IsISO8601({ strict: true }) to?: string;
  @IsOptional() @IsString() @MaxLength(80) action?: string;   // awalan, mis. "order." atau nama lengkap
  @IsOptional() @IsString() @MaxLength(60) entityType?: string;
  @IsOptional() @IsString() @MaxLength(80) entityId?: string;
  @IsOptional() @IsString() @MaxLength(36) actorId?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;        // cari di aksi / id entitas / metadata (teks)
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) before?: number;   // kursor: id log terakhir di halaman sebelumnya
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

/** Log audit hanya-baca. Tidak ada endpoint ubah/hapus. */
@Controller('audit-logs')
export class AuditLogController {
  constructor(private readonly db: DbService) {}

  @Get() @RequirePermissions('audit.view')
  async list(@CurrentActor() a: Actor, @Query() q: AuditQuery) {
    const limit = q.limit ?? 50;
    const esc = (v: string) => v.replace(/[\\%_]/g, (m) => `\\${m}`);
    const rows = (await this.db.query(
      `SELECT l.id, l.created_at AS "createdAt", l.action, l.entity_type AS "entityType", l.entity_id AS "entityId", l.metadata, l.request_id AS "requestId",
              l.actor_user_id AS "actorId", u.full_name AS "actorName", u.username AS "actorUsername", d.name AS "deviceName"
         FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_user_id LEFT JOIN devices d ON d.id=l.device_id
        WHERE l.store_id=$1
          AND ($2::timestamptz IS NULL OR l.created_at >= $2) AND ($3::timestamptz IS NULL OR l.created_at <= $3)
          AND ($4::text IS NULL OR l.action = $4 OR l.action LIKE $4 || '.%' ESCAPE '\\' OR l.action LIKE $5 ESCAPE '\\')
          AND ($6::text IS NULL OR l.entity_type = $6) AND ($7::text IS NULL OR l.entity_id = $7)
          AND ($8::text IS NULL OR l.actor_user_id::text = $8)
          AND ($9::text IS NULL OR l.action ILIKE $9 ESCAPE '\\' OR l.entity_id ILIKE $9 ESCAPE '\\' OR l.metadata::text ILIKE $9 ESCAPE '\\')
          AND ($10::bigint IS NULL OR l.id < $10)
        ORDER BY l.id DESC LIMIT $11`,
      [a.storeId, q.from ?? null, q.to ?? null, q.action ? esc(q.action) : null, q.action ? `${esc(q.action)}%` : null, q.entityType ?? null, q.entityId ?? null,
        q.actorId ?? null, q.q ? `%${esc(q.q)}%` : null, q.before ?? null, limit + 1])).rows as { id: number }[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return { rows: page, nextBefore: hasMore ? page[page.length - 1].id : null };
  }

  @Get('actions') @RequirePermissions('audit.view')
  async actions(@CurrentActor() a: Actor) {
    return (await this.db.query<{ action: string }>('SELECT DISTINCT action FROM audit_logs WHERE store_id=$1 ORDER BY action', [a.storeId])).rows.map((r) => r.action);
  }

  @Get('actors') @RequirePermissions('audit.view')
  async actors(@CurrentActor() a: Actor) {
    return (await this.db.query(`SELECT DISTINCT u.id, u.full_name AS "fullName", u.username FROM audit_logs l JOIN users u ON u.id=l.actor_user_id WHERE l.store_id=$1 ORDER BY u.full_name`, [a.storeId])).rows;
  }
}

@Module({ controllers: [AdminController, AuditLogController], providers: [AdminService] })
export class AdminModule {}

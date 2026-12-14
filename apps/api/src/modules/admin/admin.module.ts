import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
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

@Module({ controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}

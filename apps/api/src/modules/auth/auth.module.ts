import { Body, Controller, Get, HttpCode, Injectable, Module, Post, Req, UseGuards, CanActivate, ExecutionContext } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'node:crypto';
import { Request } from 'express';
import { AppError } from '../../common/errors';
import { Actor, CurrentActor, Public } from '../../common/request-context';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../common/audit.service';

class LoginDto {
  @IsString() @MinLength(1) @MaxLength(64) username!: string;
  @IsString() @MinLength(1) @MaxLength(128) password!: string;
  @IsOptional() @IsString() @MaxLength(64) storeCode?: string;
  @IsOptional() @IsUUID() deviceId?: string;
  @IsOptional() @IsString() @MaxLength(80) deviceName?: string;
  @IsOptional() @IsIn(['POS', 'KDS', 'ADMIN']) deviceKind?: 'POS' | 'KDS' | 'ADMIN';
}
class RefreshDto {
  @IsString() @MinLength(20) @MaxLength(200) refreshToken!: string;
}

const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Rate limit sederhana per IP untuk endpoint login (in-memory; cukup untuk satu instance API di LAN). */
@Injectable()
export class LoginThrottleGuard implements CanActivate {
  private hits = new Map<string, number[]>();
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= loadConfig().loginRatePerMin) throw new AppError('RATE_LIMITED', 'Terlalu banyak percobaan login, coba lagi sebentar', 429);
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

@Injectable()
export class AuthService {
  private readonly cfg = loadConfig();
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private signAccess(userId: string) {
    return jwt.sign({ sub: userId }, this.cfg.jwtAccessSecret, { expiresIn: this.cfg.accessTtlSec });
  }

  private async issue(userId: string, deviceId: string | null) {
    const refresh = randomBytes(32).toString('base64url');
    await this.db.query(`INSERT INTO refresh_tokens(user_id, device_id, token_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))`,
      [userId, deviceId, sha256(refresh), this.cfg.refreshTtlSec]);
    return { accessToken: this.signAccess(userId), refreshToken: refresh, expiresIn: this.cfg.accessTtlSec };
  }

  async login(dto: LoginDto, requestId: string) {
    const username = dto.username.trim().toLowerCase();
    const row = (await this.db.query<{ id: string; store_id: string; password_hash: string; is_active: boolean; failed_login_count: number; locked_until: Date | null }>(
      `SELECT u.id, u.store_id, u.password_hash, u.is_active, u.failed_login_count, u.locked_until
         FROM users u JOIN stores s ON s.id = u.store_id WHERE s.code = $1 AND u.username = $2`,
      [dto.storeCode ?? 'resto-etha', username])).rows[0];
    const ok = await bcrypt.compare(dto.password, row?.password_hash ?? DUMMY_HASH);
    const invalid = new AppError('INVALID_CREDENTIALS', 'Username atau password salah', 401);
    if (!row || !row.is_active) throw invalid;
    if (row.locked_until && row.locked_until > new Date()) throw new AppError('ACCOUNT_LOCKED', 'Akun terkunci sementara, coba lagi nanti', 423);
    if (!ok) {
      const failed = row.failed_login_count + 1;
      const lock = failed >= this.cfg.loginMaxFailures;
      await this.db.query(`UPDATE users SET failed_login_count = $2, locked_until = CASE WHEN $3 THEN now() + make_interval(secs => $4) END WHERE id = $1`,
        [row.id, lock ? 0 : failed, lock, this.cfg.loginLockSec]);
      await this.audit.log({ id: row.id, storeId: row.store_id, deviceId: null, requestId }, row.store_id, 'auth.login_failed', 'user', row.id, { failed });
      throw invalid;
    }
    await this.db.query('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1', [row.id]);
    if (dto.deviceId) {
      await this.db.query(
        `INSERT INTO devices(id, store_id, name, kind, last_seen_at) VALUES ($1,$2,$3,$4,now())
         ON CONFLICT (id) DO UPDATE SET last_seen_at = now(), name = EXCLUDED.name`,
        [dto.deviceId, row.store_id, dto.deviceName ?? 'Perangkat', dto.deviceKind ?? 'POS']);
      const dev = (await this.db.query<{ is_active: boolean }>('SELECT is_active FROM devices WHERE id=$1 AND store_id=$2', [dto.deviceId, row.store_id])).rows[0];
      if (!dev?.is_active) throw new AppError('DEVICE_REVOKED', 'Perangkat ini dinonaktifkan', 403);
    }
    await this.audit.log({ id: row.id, storeId: row.store_id, deviceId: dto.deviceId ?? null, requestId }, row.store_id, 'auth.login', 'user', row.id);
    return this.issue(row.id, dto.deviceId ?? null);
  }

  async refresh(token: string) {
    const hash = sha256(token);
    const t = (await this.db.query<{ id: string; user_id: string; device_id: string | null; revoked_at: Date | null; expires_at: Date }>(
      'SELECT id, user_id, device_id, revoked_at, expires_at FROM refresh_tokens WHERE token_hash = $1', [hash])).rows[0];
    if (!t) throw new AppError('UNAUTHORIZED', 'Refresh token tidak valid', 401);
    if (t.revoked_at) {
      // Pemakaian ulang token yang sudah dirotasi = indikasi pencurian: cabut seluruh sesi user.
      await this.db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [t.user_id]);
      throw new AppError('UNAUTHORIZED', 'Refresh token sudah dipakai', 401);
    }
    if (t.expires_at < new Date()) throw new AppError('UNAUTHORIZED', 'Refresh token kedaluwarsa', 401);
    const active = (await this.db.query('SELECT 1 FROM users WHERE id=$1 AND is_active', [t.user_id])).rowCount;
    if (!active) throw new AppError('UNAUTHORIZED', 'User tidak aktif', 401);
    if (t.device_id) {
      const dev = (await this.db.query<{ is_active: boolean }>('SELECT is_active FROM devices WHERE id=$1', [t.device_id])).rows[0];
      if (dev && !dev.is_active) throw new AppError('DEVICE_REVOKED', 'Perangkat ini dinonaktifkan', 403);
    }
    const upd = await this.db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [t.id]);
    if (!upd.rowCount) throw new AppError('UNAUTHORIZED', 'Refresh token sudah dipakai', 401);
    return this.issue(t.user_id, t.device_id);
  }

  async logout(token: string) {
    await this.db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [sha256(token)]);
  }
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly svc: AuthService) {}

  @Public() @UseGuards(LoginThrottleGuard) @Post('login') @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: { requestId: string }) {
    return this.svc.login(dto, req.requestId);
  }
  @Public() @Post('refresh') @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.svc.refresh(dto.refreshToken);
  }
  @Public() @Post('logout') @HttpCode(200)
  async logout(@Body() dto: RefreshDto) {
    await this.svc.logout(dto.refreshToken);
    return { loggedOut: true };
  }
  @Get('me')
  me(@CurrentActor() a: Actor) {
    return { id: a.id, username: a.username, fullName: a.fullName, storeId: a.storeId, permissions: a.permissions };
  }
}

@Module({ controllers: [AuthController], providers: [AuthService, LoginThrottleGuard] })
export class AuthModule {}

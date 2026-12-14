import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import { Permission } from '@resto/shared';
import { loadConfig } from '../config';
import { DbService } from '../db/db.service';
import { AppError, forbidden } from './errors';
import { Actor, IS_PUBLIC, PERMS_KEY } from './request-context';

export interface AccessClaims {
  sub: string;
  sid: string;
}

export async function loadActor(db: DbService, userId: string, deviceId: string | null, requestId: string): Promise<Actor | null> {
  const u = (await db.query<{ id: string; store_id: string; username: string; full_name: string; is_active: boolean }>(
    'SELECT id, store_id, username, full_name, is_active FROM users WHERE id = $1', [userId])).rows[0];
  if (!u || !u.is_active) return null;
  const perms = (await db.query<{ permission_code: Permission }>(
    `SELECT DISTINCT rp.permission_code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = $1`, [userId]))
    .rows.map((r) => r.permission_code);
  return { id: u.id, storeId: u.store_id, username: u.username, fullName: u.full_name, permissions: perms, deviceId, requestId };
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly cfg = loadConfig();
  constructor(private readonly reflector: Reflector, private readonly db: DbService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const handlers = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, handlers)) return true;
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError('UNAUTHORIZED', 'Token tidak ada', 401);
    let claims: AccessClaims;
    try {
      claims = jwt.verify(header.slice(7), this.cfg.jwtAccessSecret) as AccessClaims;
    } catch {
      throw new AppError('UNAUTHORIZED', 'Token tidak valid atau kedaluwarsa', 401);
    }
    const deviceHeader = req.headers['x-device-id'];
    const deviceId = typeof deviceHeader === 'string' && /^[0-9a-f-]{36}$/i.test(deviceHeader) ? deviceHeader : null;
    if (deviceId) {
      const dev = (await this.db.query<{ is_active: boolean }>('SELECT is_active FROM devices WHERE id=$1', [deviceId])).rows[0];
      if (dev && !dev.is_active) throw new AppError('DEVICE_REVOKED', 'Perangkat ini dinonaktifkan', 403);
    }
    const actor = await loadActor(this.db, claims.sub, deviceId, req.requestId);
    if (!actor) throw new AppError('UNAUTHORIZED', 'User tidak aktif', 401);
    req.actor = actor;
    const need = this.reflector.getAllAndOverride<Permission[]>(PERMS_KEY, handlers) ?? [];
    if (need.some((p) => !actor.permissions.includes(p))) throw forbidden();
    return true;
  }
}

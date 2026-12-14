import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Permission } from '@resto/shared';

export interface Actor {
  id: string;
  storeId: string;
  username: string;
  fullName: string;
  permissions: Permission[];
  deviceId: string | null;
  requestId: string;
}

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const PERMS_KEY = 'perms';
/** Backend wajib memeriksa permission; user harus memiliki SEMUA permission yang tercantum. */
export const RequirePermissions = (...p: Permission[]) => SetMetadata(PERMS_KEY, p);

export const CurrentActor = createParamDecorator((_d: unknown, ctx: ExecutionContext): Actor => ctx.switchToHttp().getRequest().actor);
export const hasPerm = (a: Actor, p: Permission) => a.permissions.includes(p);

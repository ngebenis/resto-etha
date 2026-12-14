import { Injectable } from '@nestjs/common';
import { DbService, Queryable } from '../db/db.service';
import { Actor } from './request-context';

const SECRET_KEYS = /pass|token|secret|pin/i;
function scrub(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEYS.test(k) ? '[REDACTED]' : scrub(x)]));
  }
  return v;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DbService) {}

  /** Tulis audit di transaksi yang sama dengan perubahan datanya (pass `client`). */
  async log(actor: Pick<Actor, 'id' | 'storeId' | 'deviceId' | 'requestId'> | null, storeId: string, action: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}, client?: Queryable) {
    const q = client ?? this.db;
    await q.query(
      `INSERT INTO audit_logs(store_id, actor_user_id, device_id, action, entity_type, entity_id, metadata, request_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [storeId, actor?.id ?? null, actor?.deviceId ?? null, action, entityType, entityId, JSON.stringify(scrub(metadata)), actor?.requestId ?? null],
    );
  }
}

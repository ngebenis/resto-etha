import { Injectable, Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Server, Socket } from 'socket.io';
import { WsEnvelope } from '@resto/shared';
import { loadConfig } from '../config';
import { DbService } from '../db/db.service';

/**
 * Gateway real-time. WebSocket hanyalah jalur notifikasi: klien harus tetap bisa
 * mengambil state terbaru via REST (reconnect/polling) dan tahan event duplikat/tak berurutan.
 */
@Injectable()
@WebSocketGateway({ path: '/ws', cors: { origin: loadConfig().corsOrigins } })
export class EventsGateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server;
  private readonly log = new Logger('WS');
  private seq = 0;

  private readonly listeners: ((storeId: string, eventType: string, entityId: string, payload: unknown) => void)[] = [];

  constructor(private readonly db: DbService) {}

  /** Pelanggan in-process (mis. antrean cetak). Dipanggil setelah transaksi commit, karena event baru dikirim sesudahnya. */
  onEmit(fn: (storeId: string, eventType: string, entityId: string, payload: unknown) => void) { this.listeners.push(fn); }

  async handleConnection(client: Socket) {
    try {
      const token = (client.handshake.auth?.token as string | undefined) ?? '';
      const claims = jwt.verify(token, loadConfig().jwtAccessSecret) as { sub: string };
      const u = (await this.db.query<{ store_id: string; is_active: boolean }>('SELECT store_id, is_active FROM users WHERE id=$1', [claims.sub])).rows[0];
      if (!u?.is_active) throw new Error('inactive');
      await client.join(`store:${u.store_id}`);
    } catch {
      client.emit('error', { code: 'UNAUTHORIZED' });
      client.disconnect(true);
    }
  }

  emit<T>(storeId: string, eventType: string, entityId: string, payload: T, version?: number) {
    const env: WsEnvelope<T> = {
      eventId: randomUUID(),
      eventType,
      occurredAt: new Date().toISOString(),
      storeId,
      entityId,
      version: version ?? ++this.seq,
      payload,
    };
    this.server?.to(`store:${storeId}`).emit(eventType, env);
    this.log.debug(`${eventType} ${entityId}`);
    for (const fn of this.listeners) {
      try { fn(storeId, eventType, entityId, payload); } catch (e) { this.log.error(`listener ${eventType}: ${(e as Error).message}`); }
    }
  }
}

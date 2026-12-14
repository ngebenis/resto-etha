import { io, Socket } from 'socket.io-client';
import type { WsEnvelope } from '@resto/shared';

export type ConnState = 'connecting' | 'online' | 'offline';

export interface RealtimeOptions {
  baseUrl: string;
  getToken: () => string;
  events: string[];
  onEvent: (e: WsEnvelope) => void;
  onState: (s: ConnState) => void;
  /** Dipanggil setelah (re)connect dan secara berkala saat WebSocket mati — ambil ulang state via REST. */
  onResync: () => void;
  pollMs?: number;
}

/**
 * Event duplikat (eventId sama) diabaikan; event tidak berurutan aman karena handler hanya memicu
 * pengambilan ulang state dari REST. Saat socket mati, polling berjalan sebagai fallback.
 */
export function startRealtime(o: RealtimeOptions): () => void {
  const seen = new Set<string>();
  let poll: ReturnType<typeof setInterval> | null = null;
  const startPoll = () => {
    if (!poll) poll = setInterval(o.onResync, o.pollMs ?? 8000);
  };
  const stopPoll = () => {
    if (poll) clearInterval(poll);
    poll = null;
  };
  o.onState('connecting');
  const socket: Socket = io(o.baseUrl, {
    path: '/ws',
    transports: ['websocket'],
    auth: (cb) => cb({ token: o.getToken() }),
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });
  socket.on('connect', () => {
    o.onState('online');
    stopPoll();
    o.onResync();
  });
  const down = () => {
    o.onState('offline');
    startPoll();
  };
  socket.on('disconnect', down);
  socket.on('connect_error', down);
  for (const ev of o.events) {
    socket.on(ev, (e: WsEnvelope) => {
      if (seen.has(e.eventId)) return;
      seen.add(e.eventId);
      if (seen.size > 500) seen.delete(seen.values().next().value as string);
      o.onEvent(e);
    });
  }
  return () => {
    stopPoll();
    socket.close();
  };
}

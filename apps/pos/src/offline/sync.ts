import { create } from 'zustand';
import type { Order, SyncResult } from '@resto/api-client';
import { api, ApiError, deviceId, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { OutboxRow, getOrder, outboxAll, outboxDelete, outboxPut, putOrder, removeOrderAndOps } from './idb';

interface SyncState {
  pending: number;       // operasi menunggu dikirim (milik user ini)
  problems: number;      // operasi CONFLICT/REJECTED/BLOCKED
  foreign: number;       // operasi milik user lain di perangkat ini
  syncing: boolean;
  lastError: string | null;
  lastSyncAt: number | null;
  oldestAt: number | null; // waktu lokal operasi tertua yang belum terkirim
}
export const useSync = create<SyncState>(() => ({ pending: 0, problems: 0, foreign: 0, syncing: false, lastError: null, lastSyncAt: null, oldestAt: null }));

/** Antrean yang tertahan lebih lama dari ini dianggap berisiko (data hanya ada di tablet). */
export const STALE_QUEUE_MS = 30 * 60 * 1000;

/** Minta penyimpanan persisten agar Android/WebView tidak menghapus IndexedDB (berisi antrean order) saat penyimpanan penuh. */
export async function requestPersistentStorage(): Promise<boolean> {
  try { return (await navigator.storage?.persist?.()) ?? false; } catch { return false; }
}

export async function refreshCounts() {
  const me = useApp.getState().me;
  const rows = await outboxAll();
  const mine = rows.filter((r) => !me || r.user_id === me.id);
  useSync.setState({
    pending: mine.filter((r) => r.sync_status === 'PENDING').length,
    problems: mine.filter((r) => r.sync_status !== 'PENDING').length,
    foreign: rows.length - mine.length,
    oldestAt: rows.length ? Math.min(...rows.map((r) => r.created_at_local)) : null,
  });
}

export async function enqueueRow(partial: Pick<OutboxRow, 'operation_type' | 'entity_id' | 'order_id' | 'payload'>, userId: string): Promise<OutboxRow> {
  const now = Date.now();
  return {
    id: uuid(), device_id: deviceId(), operation_id: uuid(), entity_type: 'order', ...partial,
    created_at_device: new Date(now).toISOString(), created_at_local: now,
    sync_status: 'PENDING', retry_count: 0, last_error: null, error_code: null, user_id: userId,
  };
}

let running = false;
let again = false;
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const MAX_BATCH = 50;

function scheduleRetry() {
  clearTimeout(retryTimer);
  // backoff eksponensial 1s,2s,4s,... maks 30s — tidak ada loop retry tanpa batas kecepatan
  const delay = Math.min(30000, 1000 * 2 ** Math.min(failures, 5));
  retryTimer = setTimeout(() => void flush(), delay);
}

/** Kirim outbox ke server. Aman dipanggil berulang; hanya satu flush berjalan pada satu waktu. */
export async function flush(): Promise<void> {
  const me = useApp.getState().me;
  if (!me) return;
  if (running) { again = true; return; }
  running = true;
  useSync.setState({ syncing: true });
  try {
    do {
      again = false;
      const rows = (await outboxAll()).filter((r) => r.user_id === me.id);
      const problemOrders = new Set(rows.filter((r) => r.sync_status === 'CONFLICT' || r.sync_status === 'REJECTED').map((r) => r.order_id));
      // Operasi sebuah order ditahan selama ada operasi sebelumnya untuk order itu yang bermasalah.
      for (const r of rows) {
        if (r.sync_status === 'PENDING' && problemOrders.has(r.order_id)) await outboxPut({ ...r, sync_status: 'BLOCKED' });
      }
      const sendable = rows.filter((r) => r.sync_status === 'PENDING' && !problemOrders.has(r.order_id)).slice(0, MAX_BATCH);
      if (!sendable.length) break;

      let res: { results: SyncResult[]; orders: Record<string, Order> };
      try {
        res = await api.post('/sync/push', {
          operations: sendable.map((r) => ({ operationId: r.operation_id, type: r.operation_type, entityId: r.entity_id, payload: r.payload, createdAtDevice: r.created_at_device })),
        });
      } catch (e) {
        if (e instanceof ApiError && !e.isNetwork && e.status >= 400 && e.status < 500) {
          const msg = e.status === 401 ? 'Sesi habis. Masuk kembali untuk melanjutkan sinkronisasi.' : e.message;
          if (e.status === 401) { useSync.setState({ lastError: msg }); break; } // antrean dipertahankan
          for (const r of sendable) await outboxPut({ ...r, sync_status: 'REJECTED', last_error: msg, error_code: e.code });
          continue;
        }
        failures++;
        const first = sendable[0];
        await outboxPut({ ...first, retry_count: first.retry_count + 1, last_error: e instanceof Error ? e.message : 'Gagal menyinkronkan' });
        useSync.setState({ lastError: e instanceof Error ? e.message : 'Gagal menyinkronkan' });
        scheduleRetry();
        break;
      }

      failures = 0;
      const byOp = new Map(sendable.map((r) => [r.operation_id, r]));
      let transient = false;
      for (const r of res.results) {
        const row = byOp.get(r.operationId);
        if (!row) continue;
        if (r.status === 'APPLIED' || r.status === 'DUPLICATE') await outboxDelete(row.seq!);
        else if (r.status === 'RETRY') { transient = true; await outboxPut({ ...row, retry_count: row.retry_count + 1, last_error: r.message ?? null, error_code: r.code ?? null }); }
        else await outboxPut({ ...row, sync_status: r.status === 'BLOCKED' ? 'BLOCKED' : r.status, last_error: r.message ?? null, error_code: r.code ?? null, error_details: r.details });
      }
      // Ganti tampilan lokal dengan state kanonik server bila tidak ada operasi tersisa untuk order tersebut.
      const left = new Set((await outboxAll()).map((r) => r.order_id));
      for (const [orderId, order] of Object.entries(res.orders)) if (!left.has(orderId)) await putOrder({ ...order, local: false });
      useSync.setState({ lastError: null, lastSyncAt: Date.now() });
      useApp.getState().bump();
      if (transient) { failures++; scheduleRetry(); break; }
      if (sendable.length === MAX_BATCH) again = true;
    } while (again);
  } finally {
    running = false;
    useSync.setState({ syncing: false });
    await refreshCounts();
  }
}

// ===== Penyelesaian konflik oleh user =====
export async function retryOrder(orderId: string) {
  for (const r of await outboxAll()) if (r.order_id === orderId && r.sync_status !== 'PENDING') await outboxPut({ ...r, sync_status: 'PENDING', last_error: null, error_code: null });
  await refreshCounts();
  await flush();
}

/** Buang seluruh perubahan lokal sebuah order. Bila order hanya ada di perangkat, order lokalnya ikut dihapus. */
export async function discardOrder(orderId: string) {
  await removeOrderAndOps(orderId);
  await refreshCounts();
  useApp.getState().bump();
}

/** Untuk konflik meja: ganti meja pada operasi pembuatan order lalu kirim ulang. */
export async function changeOrderTable(orderId: string, tableId: string, tableNumber: number, tableLabel?: string) {
  const rows = (await outboxAll()).filter((r) => r.order_id === orderId);
  const open = rows.find((r) => r.operation_type === 'ORDER_OPEN');
  if (!open) throw new Error('Operasi pembuatan order tidak ditemukan');
  await outboxPut({ ...open, payload: { ...open.payload, tableId } });
  const o = await getOrder(orderId);
  if (o) await putOrder({ ...o, tableId, tableNumber, tableLabel: tableLabel ?? String(tableNumber) });
  await retryOrder(orderId);
}

let started = false;
export function startSyncLoop() {
  if (started) return;
  started = true;
  window.addEventListener('online', () => void flush());
  setInterval(() => { if (useSync.getState().pending > 0 && !running) void flush(); }, 15000);
}

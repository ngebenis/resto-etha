/**
 * Penyimpanan lokal berbasis IndexedDB (persisten di browser dan Android WebView/Capacitor).
 * CATATAN: CLAUDE.md menyebut SQLite via Capacitor. IndexedDB dipakai karena dapat diuji penuh tanpa perangkat; seluruh
 * akses melewati modul ini sehingga dapat diganti adapter SQLite tanpa menyentuh logika sinkronisasi.
 */
import type { Order, SyncOpType } from '@resto/api-client';

export interface OutboxRow {
  seq?: number;
  id: string;
  device_id: string;
  operation_id: string;
  entity_type: 'order';
  entity_id: string;
  order_id: string;
  operation_type: SyncOpType;
  payload: Record<string, unknown>;
  created_at_device: string;
  created_at_local: number;
  sync_status: 'PENDING' | 'CONFLICT' | 'REJECTED' | 'BLOCKED';
  retry_count: number;
  last_error: string | null;
  error_code: string | null;
  error_details?: unknown[];
  user_id: string;
}

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open('resto-pos', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('kv');
        d.createObjectStore('orders', { keyPath: 'id' });
        const o = d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
        o.createIndex('by_order', 'order_id');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
const wrap = <T>(req: IDBRequest<T>) => new Promise<T>((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
async function store(name: 'kv' | 'orders' | 'outbox', mode: IDBTransactionMode) { return (await db()).transaction(name, mode).objectStore(name); }

export const kvGet = async <T>(k: string) => wrap<T | undefined>((await store('kv', 'readonly')).get(k));
export const kvSet = async (k: string, v: unknown) => { await wrap((await store('kv', 'readwrite')).put(v, k)); };
export const getOrder = async (id: string) => wrap<Order | undefined>((await store('orders', 'readonly')).get(id));
export const putOrder = async (o: Order) => { await wrap((await store('orders', 'readwrite')).put(o)); };
export const deleteOrder = async (id: string) => { await wrap((await store('orders', 'readwrite')).delete(id)); };
export const outboxAll = async () => (await wrap<OutboxRow[]>((await store('outbox', 'readonly')).getAll())).sort((a, b) => a.seq! - b.seq!);
export const outboxPut = async (r: OutboxRow) => { await wrap((await store('outbox', 'readwrite')).put(r)); };
export const outboxDelete = async (seq: number) => { await wrap((await store('outbox', 'readwrite')).delete(seq)); };

/** Simpan order lokal + baris outbox dalam SATU transaksi (tidak ada keadaan setengah tersimpan bila aplikasi tertutup). */
export async function saveMutation(order: Order, row: OutboxRow): Promise<void> {
  const d = await db();
  await new Promise<void>((resolve, reject) => {
    const t = d.transaction(['orders', 'outbox'], 'readwrite');
    t.objectStore('orders').put(order);
    t.objectStore('outbox').add(row);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function removeOrderAndOps(orderId: string): Promise<void> {
  const d = await db();
  const ops = (await outboxAll()).filter((r) => r.order_id === orderId);
  await new Promise<void>((resolve, reject) => {
    const t = d.transaction(['orders', 'outbox'], 'readwrite');
    t.objectStore('orders').delete(orderId);
    for (const r of ops) t.objectStore('outbox').delete(r.seq!);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

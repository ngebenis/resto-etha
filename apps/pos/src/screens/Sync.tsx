import { useCallback, useEffect, useState } from 'react';
import type { DiningTable, Layout } from '@resto/api-client';
import { tableText } from '@resto/shared';
import { useApp } from '../lib/store';
import { Modal } from '../lib/ui';
import { loadLayout } from '../offline/data';
import { OutboxRow, outboxAll, getOrder } from '../offline/idb';
import { changeOrderTable, discardOrder, flush, refreshCounts, retryOrder, STALE_QUEUE_MS, useSync } from '../offline/sync';

const OP_LABEL: Record<string, string> = { ORDER_OPEN: 'Buka order', ITEM_ADD: 'Tambah item', ITEM_UPDATE: 'Ubah item', ITEM_CANCEL_DRAFT: 'Hapus item draft' };
const STATUS_LABEL: Record<string, string> = { PENDING: 'Menunggu', CONFLICT: 'Konflik', REJECTED: 'Ditolak server', BLOCKED: 'Tertahan' };

export function SyncBadge({ onClick }: { onClick: () => void }) {
  const conn = useApp((s) => s.conn);
  const { pending, problems, syncing, lastError, oldestAt } = useSync();
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const stale = oldestAt !== null && now - oldestAt > STALE_QUEUE_MS;
  useEffect(() => { void refreshCounts(); }, []);
  let label = 'Online'; let cls = 'bg-emerald-600';
  if (problems > 0) { label = `Sync error · ${problems}`; cls = 'bg-red-600'; }
  else if (conn === 'offline') { label = pending ? `Offline · ${pending} antrean` : 'Offline'; cls = 'bg-slate-600'; }
  else if (lastError) { label = `Sync error · ${pending} antrean`; cls = 'bg-red-600'; }
  else if (syncing) { label = 'Menyinkronkan…'; cls = 'bg-sky-600'; }
  else if (pending) { label = `${pending} antrean`; cls = 'bg-amber-600'; }
  if (stale && !(problems > 0)) { label = `⚠ ${pending} antrean tertahan >30 mnt`; cls = 'bg-red-600'; }
  const show = stale || problems > 0 || !!lastError || syncing || pending > 0 || conn === 'offline';
  if (!show) return null;
  return <button className={`rounded-full px-3 py-1 text-sm font-medium text-white ${cls}`} onClick={onClick} aria-label="Status sinkronisasi">⟳ {label}</button>;
}

export function SyncModal({ onClose }: { onClose: () => void }) {
  const { me, tick } = useApp();
  const sync = useSync();
  const [rows, setRows] = useState<OutboxRow[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [pickFor, setPickFor] = useState<string | null>(null);
  const [tables, setTables] = useState<DiningTable[]>([]);
  const notify = useApp((s) => s.notify);

  const load = useCallback(async () => {
    const all = await outboxAll();
    setRows(all);
    const n: Record<string, string> = {};
    for (const id of new Set(all.map((r) => r.order_id))) { const o = await getOrder(id); n[id] = o ? `Meja ${tableText(o) ?? '-'} · ${o.orderNo}` : id.slice(0, 8); }
    setNames(n);
  }, []);
  useEffect(() => { void load(); }, [load, tick, sync.pending, sync.problems]);

  const mine = rows.filter((r) => r.user_id === me?.id);
  const orders = [...new Set(mine.map((r) => r.order_id))];
  const startPick = async (orderId: string) => {
    setPickFor(orderId);
    try { const l: Layout = (await loadLayout()).layout; setTables(l.tables.filter((t) => t.status === 'EMPTY')); } catch { setTables([]); }
  };

  return (
    <Modal title="Status sinkronisasi" onClose={onClose} wide>
      <p className="mb-3 text-sm text-slate-600">
        {sync.pending} menunggu · {sync.problems} bermasalah
        {sync.lastError && <span className="text-red-700"> · {sync.lastError}</span>}
        <button className="btn btn-ghost ml-3 !min-h-9 !px-3 text-sm" onClick={() => void flush()} disabled={sync.syncing}>{sync.syncing ? 'Menyinkronkan…' : 'Sinkronkan sekarang'}</button>
      </p>
      {sync.foreign > 0 && <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Ada {sync.foreign} operasi milik pengguna lain di perangkat ini. Operasi itu terkirim setelah pengguna tersebut masuk.</p>}
      {orders.length === 0 && <p className="text-slate-500">Tidak ada antrean. Semua perubahan sudah tersinkron.</p>}
      {orders.map((oid) => {
        const list = mine.filter((r) => r.order_id === oid);
        const bad = list.filter((r) => r.sync_status === 'CONFLICT' || r.sync_status === 'REJECTED');
        const tableErr = bad.find((r) => r.operation_type === 'ORDER_OPEN' && (r.error_code === 'TABLE_OCCUPIED' || r.error_code === 'TABLE_DISABLED'));
        return (
          <div key={oid} className="mb-3 rounded-xl border border-slate-200 p-3">
            <div className="mb-1 font-semibold">{names[oid]}</div>
            <ul className="mb-2 text-sm">
              {list.map((r) => (
                <li key={r.operation_id} className={r.sync_status === 'PENDING' ? 'text-slate-700' : 'text-red-800'}>
                  {OP_LABEL[r.operation_type] ?? r.operation_type} — {STATUS_LABEL[r.sync_status]}{r.last_error ? `: ${r.last_error}` : ''}
                </li>
              ))}
            </ul>
            {bad.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-ghost !min-h-10" onClick={() => void retryOrder(oid)}>Coba lagi</button>
                {tableErr && <button className="btn btn-ghost !min-h-10" onClick={() => void startPick(oid)}>Pilih meja lain</button>}
                <button className="btn btn-danger !min-h-10" onClick={() => { if (confirm('Buang semua perubahan offline untuk order ini? Tindakan ini tidak bisa dibatalkan.')) void discardOrder(oid).then(() => notify('Perubahan dibuang')); }}>Buang perubahan order ini</button>
              </div>
            )}
            {pickFor === oid && (
              <div className="mt-2 grid grid-cols-6 gap-2">
                {tables.map((t) => <button key={t.id} className="btn btn-ghost !min-h-12" onClick={() => void changeOrderTable(oid, t.id, t.tableNumber, t.tableLabel).then(() => setPickFor(null)).catch((e) => notify(e.message, 'err'))}>{t.tableNumber}</button>)}
                {tables.length === 0 && <span className="col-span-6 text-slate-500">Tidak ada meja kosong.</span>}
              </div>
            )}
          </div>
        );
      })}
    </Modal>
  );
}

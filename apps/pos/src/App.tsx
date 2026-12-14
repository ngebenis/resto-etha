import { useEffect, useState } from 'react';
import type { DiningTable, Order } from '@resto/api-client';
import { api, ApiError, uuid } from './lib/api';
import { useRealtime } from './lib/realtime';
import { useApp } from './lib/store';
import { ConnBadge, Toast } from './lib/ui';
import { Floor } from './screens/Floor';
import { History } from './screens/History';
import { Login } from './screens/Login';
import { OrderScreen } from './screens/OrderScreen';
import { ShiftModal, useShift } from './screens/Shift';

export default function App() {
  const { me, booting, boot, logout, fail, can } = useApp();
  const [orderId, setOrderId] = useState<string | null>(null);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const { shift, reload } = useShift();
  useEffect(() => { void boot(); }, [boot]);
  useRealtime(!!me);

  if (booting) return <div className="flex h-full items-center justify-center text-slate-500">Memuat…</div>;
  if (!me) return <><Login /><Toast /></>;

  const openTable = async (t: DiningTable) => {
    try {
      if (t.status === 'EMPTY') {
        if (!can('order.create')) return fail(new Error('Anda tidak punya izin membuat order'));
        const o = await api.post<Order>('/orders', { id: uuid(), tableId: t.id });
        return setOrderId(o.id);
      }
      if (t.activeOrderId) setOrderId(t.activeOrderId);
    } catch (e) {
      // Tablet lain baru saja membuka meja ini: langsung buka order yang sudah ada.
      if (e instanceof ApiError && e.code === 'TABLE_OCCUPIED') {
        const id = (e.details[0] as { activeOrderId?: string } | undefined)?.activeOrderId;
        if (id) return setOrderId(id);
      }
      fail(e);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <strong className="mr-2 text-lg">Resto Etha</strong>
        <ConnBadge />
        <span className="ml-auto text-sm text-slate-600">{me.fullName}</span>
        {can('cash_session.manage') && (
          <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setShiftOpen(true)}>
            {shift === undefined ? 'Shift…' : shift ? '● Shift terbuka' : '○ Buka shift'}
          </button>
        )}
        {can('order.refund') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => { setOrderId(null); setHistory(true); }}>Riwayat</button>}
        <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => logout()}>Keluar</button>
      </header>
      <main className="min-h-0 flex-1">
        {orderId ? <OrderScreen orderId={orderId} onBack={() => setOrderId(null)} /> : history ? <History onOpen={setOrderId} onBack={() => setHistory(false)} /> : <Floor onOpenTable={openTable} />}
      </main>
      {shiftOpen && shift !== undefined && <ShiftModal shift={shift} onClose={() => setShiftOpen(false)} onChanged={reload} />}
      <Toast />
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { DiningTable } from '@resto/api-client';
import { formatRupiah } from '@resto/shared';
import { api, ApiError } from './lib/api';
import { openTable as openTableData } from './offline/data';
import { startSyncLoop, useSync, flush, requestPersistentStorage } from './offline/sync';
import { SyncBadge, SyncModal } from './screens/Sync';
import { useRealtime } from './lib/realtime';
import { useApp } from './lib/store';
import { ConnBadge, Modal, Toast } from './lib/ui';
import { Floor } from './screens/Floor';
import { History } from './screens/History';
import { Login } from './screens/Login';
import { OrderScreen } from './screens/OrderScreen';
import { ExpensesModal } from './screens/Expenses';
import { ConsignmentModal } from './screens/Consignment';
import { CashInModal } from './screens/CashIn';
import { InventoryModal } from './screens/Inventory';
import { PayrollModal } from './screens/Payroll';
import { ReportsModal } from './screens/Reports';
import { PrintersModal } from './screens/Printers';
import { useBtPrintAgent } from './lib/useBtPrintAgent';
import { ShiftModal, useShift } from './screens/Shift';

export default function App() {
  const { me, booting, boot, logout, fail, can } = useApp();
  const [orderId, setOrderId] = useState<string | null>(null);
  const [choose, setChoose] = useState<DiningTable | null>(null);
  const [chooseList, setChooseList] = useState<{ id: string; orderNo: string; status: string; total: number; tableNumber: number | null }[]>([]);
  useEffect(() => {
    if (!choose) return;
    api.get<typeof chooseList>('/orders').then((l) => setChooseList(l.filter((o) => o.tableNumber === choose.tableNumber))).catch(fail);
  }, [choose, fail]);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [printersOpen, setPrintersOpen] = useState(false);
  const [invOpen, setInvOpen] = useState(false);
  const [expOpen, setExpOpen] = useState(false);
  const [conOpen, setConOpen] = useState(false);
  const [cashInOpen, setCashInOpen] = useState(false);
  const [repOpen, setRepOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const pending = useSync((s) => s.pending + s.problems);
  const { shift, reload } = useShift();
  useEffect(() => { void boot(); startSyncLoop(); void requestPersistentStorage(); }, [boot]);
  useEffect(() => { if (me) void flush(); }, [me]);
  useRealtime(!!me);
  useBtPrintAgent(!!me);

  if (booting) return <div className="flex h-full items-center justify-center text-slate-500">Memuat…</div>;
  if (!me) return <><Login /><Toast /></>;

  const openTable = async (t: DiningTable) => {
    try {
      if (t.status === 'EMPTY') {
        if (!can('order.create')) return fail(new Error('Anda tidak punya izin membuat order'));
        return setOrderId(await openTableData(t));
      }
      if ((t.activeOrderCount ?? 0) > 1) return setChoose(t);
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
        <img src="/logo.png" alt="Santiga Seafood Abeng" className="mr-2 h-9 w-auto" />
        <ConnBadge />
        <SyncBadge onClick={() => setSyncOpen(true)} />
        <span className="ml-auto text-sm text-slate-600">{me.fullName}</span>
        {can('cash_session.manage') && (
          <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => { void reload(); setShiftOpen(true); }}>
            {shift === undefined ? 'Shift…' : shift ? '● Shift terbuka' : '○ Buka shift'}
          </button>
        )}
        {can('inventory.view') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setInvOpen(true)}>Stok</button>}
        {can('expense.create') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setExpOpen(true)}>Pengeluaran</button>}
        {can('cash.movement') && shift && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setCashInOpen(true)}>Cash-in</button>}
        {can('consignment.record') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setConOpen(true)}>Titipan</button>}
        {can('hr.view') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setPayOpen(true)}>Gaji</button>}
        {can('report.view') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setRepOpen(true)}>Laporan</button>}
        {can('printer.manage') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => setPrintersOpen(true)}>Printer</button>}
        {can('order.refund') && <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => { setOrderId(null); setHistory(true); }}>Riwayat</button>}
        <button className="btn btn-ghost !min-h-10 text-sm" onClick={() => { if (pending > 0 && !confirm(`Ada ${pending} perubahan offline yang belum tersinkron. Perubahan tetap tersimpan di perangkat dan terkirim saat Anda masuk lagi. Keluar sekarang?`)) return; void logout(); }}>Keluar</button>
      </header>
      <main className="min-h-0 flex-1">
        {orderId ? <OrderScreen orderId={orderId} onBack={() => setOrderId(null)} onSwitch={setOrderId} /> : history ? <History onOpen={setOrderId} onBack={() => setHistory(false)} /> : <Floor onOpenTable={openTable} />}
      </main>
      {shiftOpen && shift !== undefined && <ShiftModal shift={shift} onClose={() => setShiftOpen(false)} onChanged={reload} />}
      {cashInOpen && shift && <CashInModal shiftId={shift.id} onClose={() => { setCashInOpen(false); void reload(); }} />}
      {conOpen && <ConsignmentModal onClose={() => { setConOpen(false); void reload(); }} />}
      {expOpen && <ExpensesModal onClose={() => { setExpOpen(false); void reload(); }} />}
      {payOpen && <PayrollModal onClose={() => { setPayOpen(false); void reload(); }} />}
      {repOpen && <ReportsModal onClose={() => setRepOpen(false)} />}
      {invOpen && <InventoryModal onClose={() => setInvOpen(false)} />}
      {printersOpen && <PrintersModal onClose={() => setPrintersOpen(false)} />}
      {syncOpen && <SyncModal onClose={() => setSyncOpen(false)} />}
      <Toast />
      {choose && (
        <Modal title={`Meja ${choose.tableLabel}: pilih tagihan`} onClose={() => { setChoose(null); setChooseList([]); }}>
          <div className="space-y-2">
            {chooseList.map((o) => (
              <button key={o.id} className="btn btn-ghost w-full justify-between" onClick={() => { setOrderId(o.id); setChoose(null); setChooseList([]); }}>
                <span>#{o.orderNo} · {o.status === 'OPEN' ? 'Terbuka' : 'Menunggu pembayaran'}</span><strong>{formatRupiah(o.total)}</strong>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

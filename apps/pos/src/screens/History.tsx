import { useEffect, useState } from 'react';
import type { OrderSummary } from '@resto/api-client';
import { formatRupiah, tableText } from '@resto/shared';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

export function History({ onOpen, onBack }: { onOpen: (id: string) => void; onBack: () => void }) {
  const { fail, tick } = useApp();
  const [rows, setRows] = useState<OrderSummary[] | null>(null);
  useEffect(() => { api.get<OrderSummary[]>('/orders?status=PAID').then(setRows).catch(fail); }, [fail, tick]);
  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <div className="flex items-center gap-2"><button className="btn btn-ghost" onClick={onBack}>← Denah</button><h2 className="text-xl font-bold">Riwayat order lunas</h2></div>
      <div className="card min-h-0 flex-1 overflow-y-auto">
        {!rows && <p className="p-4 text-slate-500">Memuat…</p>}
        {rows?.length === 0 && <p className="p-4 text-slate-500">Belum ada order lunas.</p>}
        <ul className="divide-y divide-slate-100">
          {rows?.map((o) => (
            <li key={o.id}><button className="flex w-full items-center gap-3 p-4 text-left active:bg-slate-50" onClick={() => onOpen(o.id)}>
              <span className="font-semibold">#{o.orderNo}</span><span className="text-slate-500">Meja {tableText(o) ?? '-'}</span>
              <span className="text-slate-500">{new Date(o.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</span>
              {o.refundedAmount > 0 && <span className="rounded-full bg-red-100 px-2 py-0.5 text-sm text-red-800">Refund {formatRupiah(o.refundedAmount)}</span>}
              <span className="ml-auto text-lg font-semibold">{formatRupiah(o.total)}</span>
            </button></li>
          ))}
        </ul>
      </div>
    </div>
  );
}

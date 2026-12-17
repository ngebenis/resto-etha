import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal, rp, useLoad } from '../lib/ui';

interface Exp { id: string; date: string; categoryName: string; description: string; amount: number; status: string; receiptRef: string | null; attachmentCount: number; createdByName: string }
interface Att { id: string; filename: string; contentType: string; sizeBytes: number; createdByName: string }
const STATUS: Record<string, string> = { PENDING_APPROVAL: 'Menunggu persetujuan', APPROVED: 'Disetujui', REJECTED: 'Ditolak', VOIDED: 'Dibatalkan' };

export function Expenses() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [onlyAtt, setOnlyAtt] = useState(false);
  const qs = [from && `from=${from}`, to && `to=${to}`, 'limit=200'].filter(Boolean).join('&');
  const [items] = useLoad<Exp[]>(`/expenses?${qs}`);
  const [view, setView] = useState<string | null>(null);
  const list = (items ?? []).filter((e) => !onlyAtt || e.attachmentCount > 0);
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Pengeluaran &amp; bukti</h2>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">Dari <input aria-label="Dari tanggal" type="date" className="rounded-lg border border-slate-300 p-2" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-sm">Sampai <input aria-label="Sampai tanggal" type="date" className="rounded-lg border border-slate-300 p-2" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={onlyAtt} onChange={(e) => setOnlyAtt(e.target.checked)} /> Hanya yang ada bukti</label>
      </div>
      <table className="w-full text-left text-sm">
        <thead><tr className="border-b text-slate-500"><th className="p-2">Tanggal</th><th>Kategori</th><th>Keterangan</th><th>Status</th><th>Pencatat</th><th className="text-right">Nominal</th><th /></tr></thead>
        <tbody>
          {list.length === 0 && <tr><td colSpan={7} className="p-3 text-slate-500">Tidak ada pengeluaran.</td></tr>}
          {list.map((e) => (
            <tr key={e.id} className="border-b border-slate-100">
              <td className="p-2">{e.date}</td><td>{e.categoryName}</td><td>{e.description}{e.receiptRef && ` · nota ${e.receiptRef}`}</td><td>{STATUS[e.status] ?? e.status}</td><td>{e.createdByName}</td>
              <td className="text-right tabular-nums">{rp(e.amount)}</td>
              <td className="p-2 text-right"><button className="btn btn-ghost !min-h-9 text-sm" disabled={e.attachmentCount === 0} onClick={() => setView(e.id)}>Bukti ({e.attachmentCount})</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {view && <Viewer expenseId={view} onClose={() => setView(null)} />}
    </div>
  );
}

function Viewer({ expenseId, onClose }: { expenseId: string; onClose: () => void }) {
  const { fail } = useApp();
  const [list, setList] = useState<Att[]>([]);
  const [src, setSrc] = useState<Record<string, string>>({});
  useEffect(() => {
    void (async () => {
      try {
        const l = await api.get<Att[]>(`/expenses/${expenseId}/attachments`);
        setList(l);
        for (const a of l) {
          const d = await api.get<{ contentType: string; dataBase64: string }>(`/expenses/attachments/${a.id}`);
          setSrc((p) => ({ ...p, [a.id]: `data:${d.contentType};base64,${d.dataBase64}` }));
        }
      } catch (e) { fail(e); }
    })();
  }, [expenseId, fail]);
  return (
    <Modal title="Bukti pengeluaran" onClose={onClose}>
      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {list.map((a) => (
          <li key={a.id} className="rounded-xl border border-slate-200 p-2">
            {a.contentType === 'application/pdf'
              ? (src[a.id] ? <a className="text-blue-700 underline" href={src[a.id]} download={a.filename}>Unduh {a.filename}</a> : 'Memuat…')
              : (src[a.id] ? <img src={src[a.id]} alt={a.filename} className="max-h-96 w-full rounded-lg object-contain" /> : 'Memuat…')}
            <div className="mt-1 text-sm text-slate-600">{a.filename} · {Math.round(a.sizeBytes / 1024)} KB · {a.createdByName}</div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

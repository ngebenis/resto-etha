import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { formatRupiah } from '@resto/shared';
import { useAct, useLoad } from '../lib/ui';

interface Row { ingredientId: string; name: string; baseUnit: string; quantity: number; avgCost: number | null; knownQuantity: number; unknownQuantity: number; averageValue: number; fifoValue: number; value: number; costMissing: boolean }
interface Val { method: 'AVERAGE' | 'FIFO'; rows: Row[]; totals: { value: number; averageValue: number; fifoValue: number; ingredientsMissingCost: number }; note: string }
interface Costing { method: 'AVERAGE' | 'FIFO'; changedAt: string | null }
const LABEL = { AVERAGE: 'Rata-rata bergerak', FIFO: 'FIFO (masuk pertama, keluar pertama)' } as const;

/** Metode valuasi stok dan nilai stok saat ini. Mengganti metode hanya berlaku untuk pergerakan stok berikutnya. */
export function CostingPanel() {
  const can = useApp((s) => s.can);
  const [cost, reloadCost] = useLoad<Costing>('/inventory/costing');
  const [val, reloadVal] = useLoad<Val>('/inventory/valuation');
  const act = useAct(async () => { await Promise.all([reloadCost(), reloadVal()]); });
  const method = cost?.method ?? 'AVERAGE';
  const other = method === 'AVERAGE' ? 'FIFO' : 'AVERAGE';

  return (
    <section className="space-y-2">
      <h3 className="font-semibold">Valuasi stok dan HPP <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-900">{LABEL[method]}</span></h3>
      <p className="rounded-lg bg-slate-50 p-2 text-sm text-slate-700">
        Nilai bahan yang terpakai (HPP) dihitung dari harga beli. <strong>Rata-rata bergerak</strong> memakai harga rata-rata seluruh stok; <strong>FIFO</strong> memakai harga pembelian paling lama lebih dulu.
        Kedua data selalu dicatat, jadi metode bisa diganti kapan saja. Penggantian <strong>hanya berlaku untuk pemakaian berikutnya</strong>; biaya yang sudah tercatat tidak berubah.
        Stok tanpa harga (mis. stok awal opname tanpa harga) <strong>tidak dihitung nol</strong>: ditandai "belum diisi" sampai ada harga dari penerimaan barang atau koreksi.
        {cost?.changedAt && <> Metode terakhir diganti {new Date(cost.changedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })}.</>}
      </p>
      {can('inventory.costing') && (
        <button className="btn btn-ghost" onClick={() => {
          if (confirm(`Ganti metode valuasi ke ${LABEL[other]}? Hanya berlaku untuk pemakaian stok berikutnya; riwayat biaya tidak berubah.`)) void act(() => api.put('/inventory/costing', { method: other }), `Metode valuasi: ${LABEL[other]}`);
        }}>Ganti ke {LABEL[other]}</button>
      )}
      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Bahan</th><th>Stok</th><th>Rata-rata / satuan</th><th>Nilai rata-rata</th><th>Nilai FIFO</th><th>Status harga</th></tr></thead>
          <tbody>{val?.rows.map((r) => (
            <tr key={r.ingredientId} className="border-b border-slate-100">
              <td className="p-3">{r.name}</td><td>{r.quantity} {r.baseUnit}</td>
              <td>{r.avgCost === null ? '—' : formatRupiah(r.avgCost)}</td><td>{formatRupiah(r.averageValue)}</td><td>{formatRupiah(r.fifoValue)}</td>
              <td>{r.costMissing ? <span className="text-amber-800">⚠ {r.unknownQuantity} {r.baseUnit} belum ada harga</span> : 'Lengkap'}</td>
            </tr>))}</tbody>
          {val && val.rows.length > 0 && <tfoot><tr className="font-bold"><td className="p-3" colSpan={3}>Total (metode aktif: {formatRupiah(val.totals.value)})</td><td>{formatRupiah(val.totals.averageValue)}</td><td>{formatRupiah(val.totals.fifoValue)}</td><td>{val.totals.ingredientsMissingCost > 0 ? `${val.totals.ingredientsMissingCost} bahan belum lengkap` : ''}</td></tr></tfoot>}
        </table>
        {val?.rows.length === 0 && <p className="p-4 text-slate-500">Belum ada stok.</p>}
      </div>
    </section>
  );
}

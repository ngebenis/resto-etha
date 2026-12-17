import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { useAct, useLoad } from '../lib/ui';
import { CostingPanel } from './Costing';
import { ModifierStock } from './ModifierStock';

interface Line { ingredientId: string; name: string; unitCode: string; quantity: number; baseQuantity: number; baseUnit: string }
interface Recipe { productId: string; productName: string; isSample: boolean; status: 'NONE' | 'DRAFT' | 'CONFIRMED'; items: Line[] }
interface Ingredient { id: string; name: string; baseUnit: string; units: { unitCode: string }[] }
interface Portion { id: string; productName: string; quantity: number; remaining: number; readyAt: string; expiresAt: string; status: string }
const STATUS = { NONE: 'Belum ada resep', DRAFT: 'Draf (belum memotong stok)', CONFIRMED: 'Terkonfirmasi (memotong stok)' } as const;
const tm = (s: string) => new Date(s).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' });

export function Recipes() {
  const can = useApp((s) => s.can);
  const [recipes, reload] = useLoad<Recipe[]>('/recipes');
  const [ings] = useLoad<Ingredient[]>('/inventory/ingredients');
  const [portions, reloadPortions] = useLoad<Portion[]>('/recipes/portions');
  const [settings, reloadSettings] = useLoad<{ readyPortionHoldMinutes: number }>('/recipes/settings');
  const act = useAct(async () => { await Promise.all([reload(), reloadPortions(), reloadSettings()]); });
  const [editing, setEditing] = useState<{ productId: string; name: string; lines: { ingredientId: string; unitCode: string; quantity: string }[] } | null>(null);
  const [hold, setHold] = useState<string>('');
  const manage = can('inventory.manage'); const approve = can('inventory.approve');
  const ingOf = (id: string) => ings?.find((i) => i.id === id);

  const start = (r: Recipe) => setEditing({ productId: r.productId, name: r.productName,
    lines: r.items.length ? r.items.map((i) => ({ ingredientId: i.ingredientId, unitCode: i.unitCode, quantity: String(i.quantity) })) : [{ ingredientId: '', unitCode: '', quantity: '' }] });
  const valid = editing && editing.lines.length > 0 && editing.lines.every((l) => l.ingredientId && Number(l.quantity) > 0);

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Resep & porsi siap saji</h2>
      <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Takaran diisi dari data resmi dapur; sistem tidak membuat takaran sendiri. Stok hanya dipotong dari resep yang <strong>terkonfirmasi</strong>, saat order dikirim ke dapur. Item dibatalkan sebelum matang: stok kembali. Item matang lalu dibatalkan: stok tidak kembali, porsinya bisa dipakai pesanan berikutnya selama belum lewat batas waktu. Bila stok kurang, penjualan tidak diblokir; kekurangan dicatat di audit log.</p>

      <div className="card flex flex-wrap items-center gap-3 p-3">
        <strong>Lama porsi matang ditahan</strong>
        <span className="text-slate-600">saat ini {settings ? (settings.readyPortionHoldMinutes === 0 ? 'tidak dipakai ulang' : `${settings.readyPortionHoldMinutes} menit`) : '…'}</span>
        {approve && <>
          <input aria-label="Menit ditahan" className="inp w-24" inputMode="numeric" placeholder="menit" value={hold} onChange={(e) => setHold(e.target.value.replace(/\D/g, ''))} />
          <button className="btn btn-primary" disabled={hold === '' || Number(hold) > 1440} onClick={async () => { if (await act(() => api.put('/recipes/settings', { readyPortionHoldMinutes: Number(hold) }), 'Batas waktu disimpan')) setHold(''); }}>Simpan</button>
          <span className="text-sm text-slate-500">0 = tidak dipakai ulang; maksimum 1440 (24 jam). Berlaku untuk pembatalan berikutnya.</span></>}
      </div>

      <div className="card overflow-x-auto"><table className="w-full text-left"><thead className="border-b text-sm text-slate-600"><tr><th className="p-3">Menu</th><th>Status</th><th>Bahan per 1 porsi</th><th></th></tr></thead>
        <tbody>{recipes?.map((r) => (
          <tr key={r.productId} className="border-b border-slate-100 align-top">
            <td className="p-3">{r.productName}{r.isSample && <em className="ml-1 text-xs text-amber-700">(contoh)</em>}</td>
            <td className={r.status === 'CONFIRMED' ? 'text-emerald-800' : 'text-slate-600'}>{STATUS[r.status]}</td>
            <td className="text-sm">{r.items.length ? r.items.map((i) => `${i.name} ${i.quantity} ${i.unitCode}`).join(', ') : '—'}</td>
            <td className="space-x-2 p-2 text-right">
              {manage && <button className="btn btn-ghost" onClick={() => start(r)}>{r.status === 'NONE' ? 'Buat resep' : 'Ubah'}</button>}
              {approve && r.status === 'DRAFT' && <button className="btn btn-primary" onClick={() => { if (confirm(`Konfirmasi resep ${r.productName}? Setelah ini stok dipotong otomatis saat order dikirim ke dapur.`)) void act(() => api.post(`/recipes/${r.productId}/confirm`), 'Resep dikonfirmasi'); }}>Konfirmasi</button>}
              {approve && r.status === 'CONFIRMED' && <button className="btn btn-ghost" onClick={() => void act(() => api.post(`/recipes/${r.productId}/unconfirm`), 'Resep dikembalikan ke draf')}>Batalkan konfirmasi</button>}
            </td></tr>))}</tbody></table></div>

      {editing && (
        <fieldset className="card space-y-2 p-3"><legend className="px-1 font-semibold">Resep {editing.name} (per 1 porsi)</legend>
          {editing.lines.map((l, idx) => {
            const ing = ingOf(l.ingredientId);
            const set = (patch: Partial<typeof l>) => setEditing({ ...editing, lines: editing.lines.map((x, i) => (i === idx ? { ...x, ...patch } : x)) });
            return (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <select aria-label="Bahan" className="inp" value={l.ingredientId} onChange={(e) => set({ ingredientId: e.target.value, unitCode: ingOf(e.target.value)?.baseUnit ?? '' })}>
                  <option value="">Pilih bahan…</option>{ings?.filter((i) => (i as Ingredient & { isActive?: boolean }).isActive !== false).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
                <input aria-label="Jumlah" className="inp w-28" inputMode="decimal" placeholder="jumlah" value={l.quantity} onChange={(e) => set({ quantity: e.target.value.replace(',', '.') })} />
                <select aria-label="Satuan" className="inp" value={l.unitCode} onChange={(e) => set({ unitCode: e.target.value })}>
                  {ing ? [ing.baseUnit, ...ing.units.map((u) => u.unitCode).filter((u) => u !== ing.baseUnit)].map((u) => <option key={u} value={u}>{u}</option>) : <option value="">—</option>}
                </select>
                <button className="btn btn-ghost" onClick={() => setEditing({ ...editing, lines: editing.lines.filter((_, i) => i !== idx) })}>Hapus</button>
              </div>
            );
          })}
          <div className="flex gap-2">
            <button className="btn btn-ghost" onClick={() => setEditing({ ...editing, lines: [...editing.lines, { ingredientId: '', unitCode: '', quantity: '' }] })}>+ Bahan</button>
            <button className="btn btn-primary" disabled={!valid} onClick={async () => {
              if (await act(() => api.put(`/recipes/${editing.productId}`, { items: editing.lines.map((l) => ({ ingredientId: l.ingredientId, unitCode: l.unitCode || undefined, quantity: Number(l.quantity) })) }), 'Resep disimpan sebagai draf')) setEditing(null);
            }}>Simpan draf</button>
            <button className="btn btn-ghost" onClick={() => setEditing(null)}>Batal</button>
          </div>
          <p className="text-xs text-slate-500">Menyimpan mengembalikan resep ke draf; konfirmasi ulang agar kembali memotong stok.</p>
        </fieldset>
      )}

      <CostingPanel />

      <ModifierStock />

      <div>
        <h3 className="mb-1 font-semibold">Porsi siap saji terakhir</h3>
        <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Menu</th><th>Sisa / awal</th><th>Matang</th><th>Batas pakai</th><th>Status</th></tr></thead>
          <tbody>{portions?.map((p) => <tr key={p.id} className="border-b border-slate-100"><td className="p-3">{p.productName}</td><td>{p.remaining} / {p.quantity}</td><td>{tm(p.readyAt)}</td><td>{tm(p.expiresAt)}</td><td>{{ HELD: 'Ditahan', USED: 'Terpakai', EXPIRED: 'Kedaluwarsa' }[p.status] ?? p.status}</td></tr>)}</tbody></table>
          {portions?.length === 0 && <p className="p-4 text-slate-500">Belum ada.</p>}</div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';
import { useAct, useLoad } from '../lib/ui';

interface Line { ingredientId: string; name: string; effect: 'ADD' | 'SUBTRACT'; unitCode: string; quantity: number }
interface Mod { modifierId: string; groupName: string; name: string; items: Line[] }
interface Ingredient { id: string; name: string; baseUnit: string; units: { unitCode: string }[] }
type Edit = { modifierId: string; title: string; lines: { ingredientId: string; effect: 'ADD' | 'SUBTRACT'; unitCode: string; quantity: string }[] };

/** Aturan stok per modifier. NONAKTIF bawaan: aturan disiapkan dulu, stok baru berubah setelah owner mengaktifkan. */
export function ModifierStock() {
  const can = useApp((s) => s.can);
  const [data, reload] = useLoad<{ enabled: boolean; modifiers: Mod[] }>('/recipes/modifier-stock');
  const [ings] = useLoad<Ingredient[]>('/inventory/ingredients');
  const act = useAct(reload);
  const [edit, setEdit] = useState<Edit | null>(null);
  const manage = can('inventory.manage'); const approve = can('inventory.approve');
  const ingOf = (id: string) => ings?.find((i) => i.id === id);
  const valid = edit && edit.lines.every((l) => l.ingredientId && Number(l.quantity) > 0);
  const enabled = data?.enabled ?? false;

  return (
    <section className="space-y-2">
      <h3 className="font-semibold">Stok modifier <span className={`ml-2 rounded-full px-2 py-0.5 text-xs ${enabled ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200 text-slate-700'}`}>{enabled ? 'AKTIF' : 'NONAKTIF'}</span></h3>
      <p className="rounded-lg bg-slate-50 p-2 text-sm text-slate-700">
        Modifier seperti "Tambah cumi" bisa menambah atau mengurangi pemakaian bahan dari resep dasar. Selama <strong>nonaktif</strong>, aturan di bawah hanya disimpan dan <strong>tidak mengubah stok</strong>.
        Saat aktif, modifier hanya berlaku untuk menu yang resep dasarnya sudah terkonfirmasi, dan hanya untuk order yang dikirim ke dapur setelah itu. Isi takaran dari data resmi dapur.
      </p>
      {approve && <button className={`btn ${enabled ? 'btn-ghost' : 'btn-primary'}`} onClick={() => {
        const msg = enabled ? 'Nonaktifkan stok modifier? Order berikutnya hanya memotong stok dari resep dasar.' : 'Aktifkan stok modifier? Order berikutnya memotong stok sesuai aturan modifier di bawah. Pastikan takaran sudah benar.';
        if (confirm(msg)) void act(() => api.put('/recipes/modifier-stock/enabled', { enabled: !enabled }), enabled ? 'Stok modifier dinonaktifkan' : 'Stok modifier diaktifkan');
      }}>{enabled ? 'Nonaktifkan' : 'Aktifkan'} stok modifier</button>}

      <div className="card overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-600"><tr><th className="p-3">Modifier</th><th>Efek pada bahan (per 1 porsi)</th><th /></tr></thead>
        <tbody>{data?.modifiers.map((m) => (
          <tr key={m.modifierId} className="border-b border-slate-100 align-top">
            <td className="p-3">{m.name} <span className="text-xs text-slate-500">({m.groupName})</span></td>
            <td>{m.items.length ? m.items.map((i) => `${i.effect === 'ADD' ? '+' : '−'}${i.quantity} ${i.unitCode} ${i.name}`).join(', ') : '—'}</td>
            <td className="p-2 text-right">{manage && <button className="btn btn-ghost" onClick={() => setEdit({ modifierId: m.modifierId, title: m.name, lines: m.items.length ? m.items.map((i) => ({ ingredientId: i.ingredientId, effect: i.effect, unitCode: i.unitCode, quantity: String(i.quantity) })) : [{ ingredientId: '', effect: 'ADD', unitCode: '', quantity: '' }] })}>{m.items.length ? 'Ubah' : 'Atur'}</button>}</td>
          </tr>))}</tbody></table>
        {data?.modifiers.length === 0 && <p className="p-4 text-slate-500">Belum ada modifier aktif. Buat di tab Menu & modifier.</p>}</div>

      {edit && (
        <fieldset className="card space-y-2 p-3"><legend className="px-1 font-semibold">Efek stok modifier {edit.title}</legend>
          {edit.lines.map((l, idx) => {
            const ing = ingOf(l.ingredientId);
            const set = (patch: Partial<typeof l>) => setEdit({ ...edit, lines: edit.lines.map((x, i) => (i === idx ? { ...x, ...patch } : x)) });
            return (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <select aria-label="Efek" className="inp" value={l.effect} onChange={(e) => set({ effect: e.target.value as 'ADD' | 'SUBTRACT' })}><option value="ADD">Tambah pemakaian</option><option value="SUBTRACT">Kurangi pemakaian</option></select>
                <select aria-label="Bahan modifier" className="inp" value={l.ingredientId} onChange={(e) => set({ ingredientId: e.target.value, unitCode: ingOf(e.target.value)?.baseUnit ?? '' })}>
                  <option value="">Pilih bahan…</option>{ings?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
                <input aria-label="Jumlah modifier" className="inp w-28" inputMode="decimal" placeholder="jumlah" value={l.quantity} onChange={(e) => set({ quantity: e.target.value.replace(',', '.') })} />
                <select aria-label="Satuan modifier" className="inp" value={l.unitCode} onChange={(e) => set({ unitCode: e.target.value })}>
                  {ing ? [ing.baseUnit, ...ing.units.map((u) => u.unitCode).filter((u) => u !== ing.baseUnit)].map((u) => <option key={u} value={u}>{u}</option>) : <option value="">—</option>}
                </select>
                <button className="btn btn-ghost" onClick={() => setEdit({ ...edit, lines: edit.lines.filter((_, i) => i !== idx) })}>Hapus</button>
              </div>);
          })}
          <div className="flex gap-2">
            <button className="btn btn-ghost" onClick={() => setEdit({ ...edit, lines: [...edit.lines, { ingredientId: '', effect: 'ADD', unitCode: '', quantity: '' }] })}>+ Bahan</button>
            <button className="btn btn-primary" disabled={!valid} onClick={async () => {
              if (await act(() => api.put(`/recipes/modifier-stock/${edit.modifierId}`, { items: edit.lines.map((l) => ({ ingredientId: l.ingredientId, effect: l.effect, unitCode: l.unitCode || undefined, quantity: Number(l.quantity) })) }), 'Aturan stok modifier disimpan')) setEdit(null);
            }}>Simpan</button>
            <button className="btn btn-ghost" onClick={() => setEdit(null)}>Batal</button>
          </div>
        </fieldset>)}
    </section>
  );
}

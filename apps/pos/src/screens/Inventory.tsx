import { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal, TextPrompt } from '../lib/ui';

interface Ingredient { id: string; name: string; baseUnit: string; minStock: number; isActive: boolean; quantity: number; low: boolean; units: { unitCode: string; factorToBase: number }[] }
interface Supplier { id: string; name: string; isActive: boolean }
interface PoRow { id: string; poNo: string; status: string; supplierName: string; total: number; createdAt: string }
interface PoItem { id: string; ingredientName: string; unitCode: string; quantity: number; unitPrice: number; receivedQuantity: number; subtotal: number }
interface Po extends PoRow { note: string | null; cancelReason: string | null; items: PoItem[]; receipts: { id: string; receivedAt: string; byName: string }[] }
interface Movement { id: string; kind: string; quantityDelta: number; balanceAfter: number; unitCost: number | null; reason: string | null; byName: string; createdAt: string }

const num = (s: string) => Number(s.replace(',', '.'));
const fmt = (n: number) => new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(n);
const PO_STATUS: Record<string, [string, string]> = {
  DRAFT: ['Draft', 'bg-slate-200 text-slate-800'], SUBMITTED: ['Diajukan', 'bg-sky-100 text-sky-900'], PARTIALLY_RECEIVED: ['Diterima sebagian', 'bg-amber-100 text-amber-900'],
  RECEIVED: ['Diterima', 'bg-emerald-100 text-emerald-900'], CANCELLED: ['Dibatalkan', 'bg-red-100 text-red-800'],
};
const KIND: Record<string, string> = { OPENING: 'Saldo awal', RECEIPT: 'Penerimaan', ADJUSTMENT: 'Koreksi', WASTE: 'Waste', OPNAME: 'Stock opname' };

export function InventoryModal({ onClose }: { onClose: () => void }) {
  const { can } = useApp();
  const [tab, setTab] = useState<'stock' | 'buy'>('stock');
  return (
    <Modal title="Persediaan" onClose={onClose} wide>
      <div className="mb-3 flex gap-2">
        <button className={`btn ${tab === 'stock' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('stock')}>Stok</button>
        <button className={`btn ${tab === 'buy' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('buy')}>Pembelian</button>
      </div>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Stok berubah hanya lewat penerimaan barang, waste, koreksi, dan stock opname. Penjualan mengurangi stok hanya untuk menu dengan resep terkonfirmasi (lihat tab Resep di dashboard admin).</p>
      {tab === 'stock' ? <StockTab canManage={can('inventory.manage')} canWaste={can('inventory.waste')} canApprove={can('inventory.approve')} /> : <BuyTab canManage={can('inventory.manage')} />}
    </Modal>
  );
}

function useList<T>(path: string) {
  const { fail, tick } = useApp();
  const [data, setData] = useState<T[]>([]);
  const load = useCallback(async () => { try { setData(await api.get<T[]>(path)); } catch (e) { fail(e); } }, [path, fail]);
  useEffect(() => { void load(); }, [load, tick]);
  return [data, load] as const;
}

function StockTab({ canManage, canWaste, canApprove }: { canManage: boolean; canWaste: boolean; canApprove: boolean }) {
  const { fail, notify } = useApp();
  const [items, load] = useList<Ingredient>('/inventory/ingredients');
  const [units] = useList<{ code: string; name: string }>('/inventory/units');
  const [sub, setSub] = useState<null | { card: Ingredient } | { waste: Ingredient } | { adjust: Ingredient } | { conv: Ingredient } | 'opname'>(null);
  const [f, setF] = useState({ name: '', unit: 'g', min: '' });
  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); await load(); return true; } catch (e) { fail(e); return false; } };
  const low = items.filter((i) => i.low).length;
  return (
    <div>
      {low > 0 && <p role="alert" className="mb-2 rounded-lg bg-red-50 p-2 font-medium text-red-800">⚠ {low} bahan di bawah stok minimum</p>}
      <div className="mb-2 flex gap-2">{canApprove && <button className="btn btn-ghost !min-h-10" onClick={() => setSub('opname')}>Stock opname</button>}</div>
      <ul className="divide-y divide-slate-100">
        {items.length === 0 && <li className="p-3 text-slate-500">Belum ada bahan. Tambahkan di bawah.</li>}
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="mr-auto">
              <div className="font-semibold">{i.name} {i.low && <span className="ml-1 rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800">Stok rendah</span>}{!i.isActive && <span className="ml-1 text-xs text-slate-500">(nonaktif)</span>}</div>
              <div className="text-sm text-slate-600">{fmt(i.quantity)} {i.baseUnit}{i.minStock > 0 && ` · minimum ${fmt(i.minStock)}`}{i.units.length > 0 && ` · ${i.units.map((u) => `1 ${u.unitCode} = ${fmt(u.factorToBase)} ${i.baseUnit}`).join(', ')}`}</div>
            </div>
            <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setSub({ card: i })}>Kartu stok</button>
            {canWaste && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setSub({ waste: i })}>Waste</button>}
            {canApprove && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setSub({ adjust: i })}>Koreksi</button>}
            {canManage && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setSub({ conv: i })}>+ Konversi</button>}
          </li>
        ))}
      </ul>
      {canManage && (
        <fieldset className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-4">
          <legend className="px-1 text-sm font-semibold">Tambah bahan</legend>
          <input className="rounded-lg border border-slate-300 p-2" placeholder="Nama bahan" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <select aria-label="Satuan dasar" className="rounded-lg border border-slate-300 p-2" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>{units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}</select>
          <input aria-label="Stok minimum" className="rounded-lg border border-slate-300 p-2" placeholder="Stok minimum (opsional)" inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} />
          <button className="btn btn-primary" disabled={!f.name.trim()} onClick={async () => { if (await act(() => api.post('/inventory/ingredients', { name: f.name.trim(), baseUnit: f.unit, ...(f.min ? { minStock: num(f.min) } : {}) }), 'Bahan ditambahkan')) setF({ ...f, name: '', min: '' }); }}>Tambah</button>
        </fieldset>
      )}

      {sub && typeof sub === 'object' && 'card' in sub && <Card ing={sub.card} onClose={() => setSub(null)} />}
      {sub && typeof sub === 'object' && 'conv' in sub && <Conv ing={sub.conv} units={units} onClose={() => setSub(null)} onSave={(code, factor) => act(() => api.put(`/inventory/ingredients/${sub.conv.id}/units`, { unitCode: code, factorToBase: factor }), 'Konversi disimpan').then(() => setSub(null))} />}
      {sub && typeof sub === 'object' && 'waste' in sub && <QtyReason key="w" title={`Waste: ${sub.waste.name}`} unit={sub.waste.baseUnit} signed={false} onClose={() => setSub(null)} onSubmit={(q, reason) => act(() => api.post('/inventory/waste', { id: uuid(), ingredientId: sub.waste.id, quantity: q, reason }), 'Waste dicatat').then(() => setSub(null))} />}
      {sub && typeof sub === 'object' && 'adjust' in sub && <QtyReason key="a" title={`Koreksi stok: ${sub.adjust.name}`} unit={sub.adjust.baseUnit} signed onClose={() => setSub(null)} onSubmit={(q, reason, unitCost) => act(() => api.post('/inventory/adjustments', { id: uuid(), ingredientId: sub.adjust.id, delta: q, reason, ...(unitCost !== undefined ? { unitCost } : {}) }), 'Koreksi dicatat').then(() => setSub(null))} />}
      {sub === 'opname' && <Opname items={items} onClose={() => setSub(null)} onSubmit={(lines, note) => act(() => api.post('/inventory/opname', { id: uuid(), note, lines }), 'Stock opname tersimpan').then(() => setSub(null))} />}
    </div>
  );
}

function QtyReason({ title, unit, signed, onClose, onSubmit }: { title: string; unit: string; signed: boolean; onClose: () => void; onSubmit: (q: number, reason: string, unitCost?: number) => unknown }) {
  const [q, setQ] = useState(''); const [r, setR] = useState(''); const [c, setC] = useState('');
  const n = num(q);
  return (
    <Modal title={title} onClose={onClose}>
      <label className="block text-sm text-slate-600">{signed ? `Selisih dalam ${unit} (negatif untuk mengurangi)` : `Jumlah dalam ${unit}`}</label>
      <input autoFocus aria-label="Jumlah" className="mb-3 w-full rounded-xl border border-slate-300 p-3 text-lg" inputMode="decimal" value={q} onChange={(e) => setQ(e.target.value)} />
      {signed && n > 0 && <>
        <label className="block text-sm text-slate-600">Harga per {unit} (Rp, opsional)</label>
        <input aria-label="Harga per satuan" className="mb-3 w-full rounded-xl border border-slate-300 p-3 text-lg" inputMode="decimal" placeholder="Kosongkan bila belum tahu" value={c} onChange={(e) => setC(e.target.value)} />
        <p className="-mt-2 mb-3 text-xs text-slate-500">Tidak wajib. Tanpa harga, stok ini ditandai &quot;harga belum diisi&quot; di laporan HPP dan tidak dihitung nol.</p>
      </>}
      <label className="block text-sm text-slate-600">Alasan</label>
      <input aria-label="Alasan" className="mb-4 w-full rounded-xl border border-slate-300 p-3 text-lg" value={r} onChange={(e) => setR(e.target.value)} />
      <button className="btn btn-primary w-full" disabled={!Number.isFinite(n) || n === 0 || (!signed && n < 0) || r.trim().length < 3 || (c.trim() !== '' && !(num(c) >= 0))} onClick={() => onSubmit(n, r.trim(), signed && n > 0 && c.trim() !== '' ? num(c) : undefined)}>Simpan</button>
    </Modal>
  );
}

function Conv({ ing, units, onClose, onSave }: { ing: Ingredient; units: { code: string; name: string }[]; onClose: () => void; onSave: (code: string, f: number) => unknown }) {
  const [code, setCode] = useState(units.find((u) => u.code !== ing.baseUnit)?.code ?? ''); const [f, setF] = useState('');
  return (
    <Modal title={`Konversi satuan: ${ing.name}`} onClose={onClose}>
      <div className="mb-3 flex items-center gap-2">1
        <select aria-label="Satuan" className="rounded-lg border border-slate-300 p-2" value={code} onChange={(e) => setCode(e.target.value)}>{units.filter((u) => u.code !== ing.baseUnit).map((u) => <option key={u.code} value={u.code}>{u.code}</option>)}</select>
        = <input aria-label="Faktor" className="w-28 rounded-lg border border-slate-300 p-2" inputMode="decimal" value={f} onChange={(e) => setF(e.target.value)} /> {ing.baseUnit}
      </div>
      <button className="btn btn-primary w-full" disabled={!code || !(num(f) > 0)} onClick={() => onSave(code, num(f))}>Simpan konversi</button>
    </Modal>
  );
}

function Card({ ing, onClose }: { ing: Ingredient; onClose: () => void }) {
  const { fail } = useApp();
  const [rows, setRows] = useState<Movement[] | null>(null);
  useEffect(() => { api.get<{ movements: Movement[] }>(`/inventory/ingredients/${ing.id}/movements?limit=100`).then((r) => setRows(r.movements)).catch(fail); }, [ing.id, fail]);
  return (
    <Modal title={`Kartu stok: ${ing.name}`} onClose={onClose} wide>
      {!rows ? <p>Memuat…</p> : rows.length === 0 ? <p className="text-slate-500">Belum ada pergerakan stok.</p> : (
        <table className="w-full text-sm [&_td]:px-2 [&_th]:px-2"><thead><tr className="text-left text-slate-500"><th>Waktu</th><th>Jenis</th><th className="text-right">Perubahan</th><th className="text-right">Saldo</th><th>Oleh / alasan</th></tr></thead>
          <tbody>{rows.map((m) => (
            <tr key={m.id} className="border-t border-slate-100">
              <td>{new Date(m.createdAt).toLocaleString('id-ID')}</td><td>{KIND[m.kind] ?? m.kind}</td>
              <td className={`text-right font-medium ${m.quantityDelta < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{m.quantityDelta > 0 ? '+' : ''}{fmt(m.quantityDelta)} {ing.baseUnit}</td>
              <td className="text-right">{fmt(m.balanceAfter)}</td><td>{m.byName}{m.reason ? ` — ${m.reason}` : ''}{m.unitCost != null ? ` · Rp${fmt(m.unitCost)}/${ing.baseUnit}` : ''}</td>
            </tr>))}</tbody></table>
      )}
    </Modal>
  );
}

function Opname({ items, onClose, onSubmit }: { items: Ingredient[]; onClose: () => void; onSubmit: (lines: { ingredientId: string; countedQuantity: number; unitCost?: number }[], note: string) => unknown }) {
  const [v, setV] = useState<Record<string, string>>({}); const [pr, setPr] = useState<Record<string, string>>({}); const [note, setNote] = useState('');
  const lines = items.filter((i) => v[i.id] !== undefined && v[i.id] !== '' && num(v[i.id]) >= 0).map((i) => ({ ingredientId: i.id, countedQuantity: num(v[i.id]), ...((pr[i.id] ?? '').trim() !== '' && num(pr[i.id]) >= 0 ? { unitCost: num(pr[i.id]) } : {}) }));
  return (
    <Modal title="Stock opname" onClose={onClose} wide>
      <p className="mb-2 text-sm text-slate-600">Isi hasil hitung fisik dalam satuan dasar. Bahan yang dikosongkan tidak diubah. Selisih dicatat sebagai movement dan masuk audit. Bahan tanpa riwayat dicatat sebagai saldo awal. Kolom harga per satuan dasar <strong>tidak wajib</strong>: dipakai hanya bila hitungan lebih besar dari sistem; bila kosong stok itu ditandai &quot;harga belum diisi&quot; (tidak dihitung nol).</p>
      <div className="max-h-[50vh] space-y-1 overflow-y-auto">{items.filter((i) => i.isActive).map((i) => (
        <label key={i.id} className="flex items-center gap-2"><span className="mr-auto">{i.name} <span className="text-sm text-slate-500">(sistem: {fmt(i.quantity)} {i.baseUnit})</span></span>
          <input aria-label={`Hitungan ${i.name}`} className="w-32 rounded-lg border border-slate-300 p-2 text-right" inputMode="decimal" value={v[i.id] ?? ''} onChange={(e) => setV({ ...v, [i.id]: e.target.value })} /> {i.baseUnit}
          <input aria-label={`Harga ${i.name}`} className="w-28 rounded-lg border border-slate-300 p-2 text-right" inputMode="decimal" placeholder="Rp/satuan" value={pr[i.id] ?? ''} onChange={(e) => setPr({ ...pr, [i.id]: e.target.value })} /></label>))}</div>
      <input aria-label="Catatan opname" className="my-3 w-full rounded-xl border border-slate-300 p-3" placeholder="Catatan (mis. opname awal bulan)" value={note} onChange={(e) => setNote(e.target.value)} />
      <button className="btn btn-primary w-full" disabled={lines.length === 0} onClick={() => onSubmit(lines, note.trim())}>Simpan opname ({lines.length} bahan)</button>
    </Modal>
  );
}

function BuyTab({ canManage }: { canManage: boolean }) {
  const { fail, notify } = useApp();
  const [pos, loadPos] = useList<PoRow>('/purchasing/orders');
  const [sups, loadSups] = useList<Supplier>('/suppliers');
  const [ings] = useList<Ingredient>('/inventory/ingredients');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [sn, setSn] = useState('');
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">Purchase order</h3>
        {canManage && <button className="btn btn-primary !min-h-10" disabled={sups.filter((s) => s.isActive).length === 0 || ings.length === 0} onClick={() => setCreating(true)}>+ Buat PO</button>}
      </div>
      <ul className="divide-y divide-slate-100">
        {pos.length === 0 && <li className="p-3 text-slate-500">Belum ada PO.</li>}
        {pos.map((p) => (
          <li key={p.id}><button className="flex w-full items-center gap-3 py-2 text-left" onClick={() => setOpen(p.id)}>
            <span className="font-semibold">{p.poNo}</span><span className="mr-auto text-slate-600">{p.supplierName}</span>
            <span className={`rounded-full px-2 py-0.5 text-sm ${PO_STATUS[p.status][1]}`}>{PO_STATUS[p.status][0]}</span><span>{formatRupiah(p.total)}</span></button></li>
        ))}
      </ul>
      <h3 className="mb-1 mt-4 font-semibold">Supplier</h3>
      <p className="text-sm text-slate-700">{sups.length === 0 ? 'Belum ada supplier.' : sups.map((s) => s.name + (s.isActive ? '' : ' (nonaktif)')).join(' · ')}</p>
      {canManage && (
        <div className="mt-2 flex gap-2"><input aria-label="Nama supplier" className="flex-1 rounded-lg border border-slate-300 p-2" placeholder="Nama supplier baru" value={sn} onChange={(e) => setSn(e.target.value)} />
          <button className="btn btn-ghost" disabled={!sn.trim()} onClick={async () => { try { await api.post('/suppliers', { name: sn.trim() }); setSn(''); notify('Supplier ditambahkan'); await loadSups(); } catch (e) { fail(e); } }}>Tambah supplier</button></div>
      )}
      {creating && <CreatePo sups={sups.filter((s) => s.isActive)} ings={ings.filter((i) => i.isActive)} onClose={() => setCreating(false)} onDone={async (id) => { setCreating(false); await loadPos(); setOpen(id); }} />}
      {open && <PoDetail id={open} canManage={canManage} onClose={() => setOpen(null)} onChanged={loadPos} />}
    </div>
  );
}

function CreatePo({ sups, ings, onClose, onDone }: { sups: Supplier[]; ings: Ingredient[]; onClose: () => void; onDone: (id: string) => unknown }) {
  const { fail } = useApp();
  const [sup, setSup] = useState(sups[0]?.id ?? '');
  const [lines, setLines] = useState([{ ing: ings[0]?.id ?? '', unit: ings[0]?.baseUnit ?? '', qty: '', price: '' }]);
  const unitsOf = (id: string) => { const i = ings.find((x) => x.id === id); return i ? [i.baseUnit, ...i.units.map((u) => u.unitCode)] : []; };
  const set = (k: number, p: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, i) => (i === k ? { ...l, ...p } : l)));
  const valid = sup && lines.every((l) => l.ing && l.unit && num(l.qty) > 0 && Number.isInteger(num(l.price)) && num(l.price) >= 0 && l.price !== '');
  return (
    <Modal title="Buat purchase order" onClose={onClose} wide>
      <select aria-label="Supplier" className="mb-3 w-full rounded-lg border border-slate-300 p-2" value={sup} onChange={(e) => setSup(e.target.value)}>{sups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      {lines.map((l, k) => (
        <div key={k} className="mb-2 grid grid-cols-12 gap-2">
          <select aria-label="Bahan" className="col-span-4 rounded-lg border border-slate-300 p-2" value={l.ing} onChange={(e) => set(k, { ing: e.target.value, unit: ings.find((i) => i.id === e.target.value)?.baseUnit ?? '' })}>{ings.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
          <input aria-label="Jumlah" className="col-span-2 rounded-lg border border-slate-300 p-2" placeholder="Jumlah" inputMode="decimal" value={l.qty} onChange={(e) => set(k, { qty: e.target.value })} />
          <select aria-label="Satuan" className="col-span-2 rounded-lg border border-slate-300 p-2" value={l.unit} onChange={(e) => set(k, { unit: e.target.value })}>{unitsOf(l.ing).map((u) => <option key={u}>{u}</option>)}</select>
          <input aria-label="Harga per satuan" className="col-span-3 rounded-lg border border-slate-300 p-2" placeholder="Harga/satuan (Rp)" inputMode="numeric" value={l.price} onChange={(e) => set(k, { price: e.target.value })} />
          <button className="btn btn-ghost !min-h-10 col-span-1 !px-2" aria-label="Hapus baris" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, i) => i !== k))}>✕</button>
        </div>
      ))}
      <button className="btn btn-ghost mb-3" onClick={() => setLines([...lines, { ing: ings[0]?.id ?? '', unit: ings[0]?.baseUnit ?? '', qty: '', price: '' }])}>+ Baris</button>
      <button className="btn btn-primary w-full" disabled={!valid} onClick={async () => {
        try { const id = uuid(); await api.post('/purchasing/orders', { id, supplierId: sup, items: lines.map((l) => ({ ingredientId: l.ing, unitCode: l.unit, quantity: num(l.qty), unitPrice: num(l.price) })) }); onDone(id); } catch (e) { fail(e); }
      }}>Simpan sebagai draft</button>
    </Modal>
  );
}

function PoDetail({ id, canManage, onClose, onChanged }: { id: string; canManage: boolean; onClose: () => void; onChanged: () => unknown }) {
  const { fail, notify } = useApp();
  const [po, setPo] = useState<Po | null>(null);
  const [recv, setRecv] = useState<Record<string, string> | null>(null);
  const [cancel, setCancel] = useState(false);
  const load = useCallback(async () => { try { setPo(await api.get<Po>(`/purchasing/orders/${id}`)); } catch (e) { fail(e); } }, [id, fail]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); await load(); await onChanged(); return true; } catch (e) { fail(e); return false; } };
  if (!po) return <Modal title="PO" onClose={onClose}><p>Memuat…</p></Modal>;
  const canRecv = canManage && (po.status === 'SUBMITTED' || po.status === 'PARTIALLY_RECEIVED');
  return (
    <Modal title={`${po.poNo} · ${(po as unknown as { supplierName: string }).supplierName}`} onClose={onClose} wide>
      <p className="mb-2"><span className={`rounded-full px-2 py-0.5 text-sm ${PO_STATUS[po.status][1]}`}>{PO_STATUS[po.status][0]}</span>{po.cancelReason && <span className="ml-2 text-sm text-red-700">Alasan batal: {po.cancelReason}</span>}</p>
      <table className="mb-3 w-full text-sm"><thead><tr className="text-left text-slate-500"><th>Bahan</th><th className="text-right">Pesan</th><th className="text-right">Diterima</th><th className="text-right">Harga</th><th className="text-right">Subtotal</th>{recv && <th className="text-right">Terima sekarang</th>}</tr></thead>
        <tbody>{po.items.map((i) => (
          <tr key={i.id} className="border-t border-slate-100"><td>{i.ingredientName}</td><td className="text-right">{fmt(i.quantity)} {i.unitCode}</td><td className="text-right">{fmt(i.receivedQuantity)}</td><td className="text-right">{formatRupiah(i.unitPrice)}</td><td className="text-right">{formatRupiah(i.subtotal)}</td>
            {recv && <td className="text-right"><input aria-label={`Terima ${i.ingredientName}`} className="w-24 rounded-lg border border-slate-300 p-1 text-right" inputMode="decimal" value={recv[i.id] ?? ''} onChange={(e) => setRecv({ ...recv, [i.id]: e.target.value })} /></td>}</tr>))}</tbody></table>
      <div className="flex flex-wrap gap-2">
        {canManage && po.status === 'DRAFT' && <button className="btn btn-primary" onClick={() => run(() => api.post(`/purchasing/orders/${id}/submit`), 'PO diajukan')}>Ajukan PO</button>}
        {canRecv && !recv && <button className="btn btn-ok" onClick={() => setRecv(Object.fromEntries(po.items.map((i) => [i.id, String(Math.round((i.quantity - i.receivedQuantity) * 1000) / 1000)])))}>Terima barang</button>}
        {recv && <button className="btn btn-ok" onClick={async () => {
          const items = po.items.map((i) => ({ poItemId: i.id, quantity: num(recv[i.id] ?? '0') })).filter((i) => i.quantity > 0);
          if (await run(() => api.post(`/purchasing/orders/${id}/receive`, { id: uuid(), items }), 'Penerimaan dicatat, stok bertambah')) setRecv(null);
        }}>Simpan penerimaan</button>}
        {canManage && (po.status === 'DRAFT' || po.status === 'SUBMITTED') && <button className="btn btn-ghost text-red-700" onClick={() => setCancel(true)}>Batalkan PO</button>}
      </div>
      {po.receipts.length > 0 && <p className="mt-3 text-sm text-slate-600">Penerimaan: {po.receipts.map((r) => `${new Date(r.receivedAt).toLocaleString('id-ID')} (${r.byName})`).join('; ')}</p>}
      {cancel && <TextPrompt title="Batalkan PO?" label="Alasan pembatalan" confirmText="Ya, batalkan" onClose={() => setCancel(false)} onSubmit={async (reason) => { if (await run(() => api.post(`/purchasing/orders/${id}/cancel`, { reason }), 'PO dibatalkan')) setCancel(false); }} />}
    </Modal>
  );
}

import { useState } from 'react';
import type { Catalog, ModifierGroup } from '@resto/api-client';
import { Modal, num, rp, useAct, useLoad } from '../lib/ui';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

export function Menu() {
  const can = useApp((s) => s.can)('menu.manage');
  const [cat, reloadCat] = useLoad<Catalog>('/menu/catalog');
  const [stations] = useLoad<{ id: string; name: string }[]>('/kitchen/stations');
  const [groups, reloadGroups] = useLoad<ModifierGroup[]>('/menu/modifier-groups'); // semua pilihan, termasuk nonaktif
  const act = useAct(async () => { await Promise.all([reloadCat(), reloadGroups()]); });
  const [sub, setSub] = useState<'produk' | 'modifier'>('produk');
  return (
    <div>
      <div className="mb-3 flex gap-2"><h2 className="mr-4 text-xl font-bold">Menu</h2>
        {(['produk', 'modifier'] as const).map((k) => <button key={k} role="tab" aria-selected={sub === k} className={`btn ${sub === k ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setSub(k)}>{k === 'produk' ? 'Produk & kategori' : 'Modifier'}</button>)}</div>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Menu & harga di database adalah data contoh sampai Anda mengisi data resmi. Perubahan harga hanya berlaku untuk order baru; order lama tetap memakai harga saat dipesan.</p>
      {cat && sub === 'produk' && <Products cat={cat} can={can} act={act} stations={stations ?? []} />}
      {cat && sub === 'modifier' && <Modifiers cat={cat} groups={groups ?? []} can={can} act={act} />}
    </div>
  );
}
type Act = ReturnType<typeof useAct>;

function Products({ cat, can, act, stations }: { cat: Catalog; can: boolean; act: Act; stations: { id: string; name: string }[] }) {
  const [np, setNp] = useState({ categoryId: '', name: '', price: '' });
  const [nc, setNc] = useState('');
  const [price, setPrice] = useState<Record<string, string>>({});
  return (
    <div>
      {can && <div className="card mb-3 flex flex-wrap items-end gap-2 p-3">
        <label className="text-sm">Kategori baru<input className="inp block" value={nc} onChange={(e) => setNc(e.target.value)} /></label>
        <button className="btn btn-ghost" disabled={nc.trim().length < 1} onClick={async () => { if (await act(() => api.post('/menu/categories', { name: nc.trim() }), 'Kategori dibuat')) setNc(''); }}>Tambah kategori</button>
        <span className="mx-3 h-8 border-l" />
        <label className="text-sm">Kategori<select className="inp block" value={np.categoryId} onChange={(e) => setNp({ ...np, categoryId: e.target.value })}><option value="">Pilih…</option>{cat.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="text-sm">Nama produk<input className="inp block" value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} /></label>
        <label className="text-sm">Harga (Rp)<input className="inp block w-32" inputMode="numeric" value={np.price} onChange={(e) => setNp({ ...np, price: e.target.value })} /></label>
        <button className="btn btn-primary" disabled={!np.categoryId || !np.name.trim() || np.price === ''} onClick={async () => { if (await act(() => api.post('/menu/products', { categoryId: np.categoryId, name: np.name.trim(), price: num(np.price) }), 'Produk dibuat')) setNp({ ...np, name: '', price: '' }); }}>Tambah produk</button>
      </div>}
      {cat.categories.map((c) => (
        <section key={c.id} className="mb-4"><h3 className="mb-1 font-semibold">{c.name}</h3>
          <div className="card divide-y divide-slate-100">
            {cat.products.filter((p) => p.categoryId === c.id).map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-2 p-3">
                <span className="mr-auto">{p.name}{p.isSample && <em className="ml-2 text-xs text-amber-700">(contoh)</em>}{!p.isAvailable && <span className="ml-2 text-sm text-red-700">Habis</span>}</span>
                {can ? <>
                  {stations.length > 1 && <select aria-label={`Stasiun dapur ${p.name}`} className="inp" value={p.stationId ?? ''} onChange={(e) => e.target.value && void act(() => api.patch(`/menu/products/${p.id}`, { stationId: e.target.value }), 'Stasiun dapur diubah')}>{!p.stationId && <option value="">(belum diatur)</option>}{stations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
                  <input aria-label={`Harga ${p.name}`} className="inp w-28 text-right" inputMode="numeric" value={price[p.id] ?? String(p.price)} onChange={(e) => setPrice({ ...price, [p.id]: e.target.value })} />
                  <button className="btn btn-ghost" disabled={price[p.id] === undefined || num(price[p.id]) === p.price} onClick={async () => { if (await act(() => api.patch(`/menu/products/${p.id}`, { price: num(price[p.id]) }), 'Harga diperbarui')) setPrice(({ [p.id]: _x, ...r }) => r); }}>Simpan harga</button>
                  <button className="btn btn-ghost" onClick={() => act(() => api.patch(`/menu/products/${p.id}`, { isAvailable: !p.isAvailable }), p.isAvailable ? 'Ditandai habis' : 'Tersedia kembali')}>{p.isAvailable ? 'Tandai habis' : 'Tersedia'}</button>
                  <button className="btn btn-ghost text-red-700" onClick={() => confirm(`Sembunyikan ${p.name} dari menu?`) && act(() => api.patch(`/menu/products/${p.id}`, { isActive: false }), 'Produk disembunyikan')}>Sembunyikan</button>
                </> : <strong>{rp(p.price)}</strong>}
              </div>))}
            {cat.products.filter((p) => p.categoryId === c.id).length === 0 && <p className="p-3 text-slate-500">Belum ada produk.</p>}
          </div></section>))}
    </div>
  );
}

function Modifiers({ cat, groups, can, act }: { cat: Catalog; groups: ModifierGroup[]; can: boolean; act: Act }) {
  const [ng, setNg] = useState({ name: '', min: '0', max: '1' });
  const [link, setLink] = useState<ModifierGroup | null>(null);
  const [nm, setNm] = useState<Record<string, { name: string; price: string }>>({});
  return (
    <div>
      {can && <div className="card mb-3 flex flex-wrap items-end gap-2 p-3">
        <label className="text-sm">Grup baru (mis. Level Pedas)<input className="inp block" value={ng.name} onChange={(e) => setNg({ ...ng, name: e.target.value })} /></label>
        <label className="text-sm">Min pilih<input className="inp block w-20" inputMode="numeric" value={ng.min} onChange={(e) => setNg({ ...ng, min: e.target.value })} /></label>
        <label className="text-sm">Maks pilih<input className="inp block w-20" inputMode="numeric" value={ng.max} onChange={(e) => setNg({ ...ng, max: e.target.value })} /></label>
        <button className="btn btn-primary" disabled={!ng.name.trim() || num(ng.max) < 1 || num(ng.max) < num(ng.min)} onClick={async () => { if (await act(() => api.post('/menu/modifier-groups', { name: ng.name.trim(), minSelect: num(ng.min), maxSelect: num(ng.max) }), 'Grup dibuat')) setNg({ name: '', min: '0', max: '1' }); }}>Tambah grup</button>
      </div>}
      <p className="mb-3 text-sm text-slate-600">Min pilih ≥ 1 berarti wajib dipilih saat memesan produk. Di POS, produk yang punya grup modifier membuka pemilih saat diketuk.</p>
      {groups.length === 0 && <p className="card p-4 text-slate-500">Belum ada grup modifier.</p>}
      {groups.map((g) => {
        const f = nm[g.id] ?? { name: '', price: '' };
        return (
          <section key={g.id} className="card mb-3 p-4">
            <div className="flex flex-wrap items-baseline gap-2"><strong className="text-lg">{g.name}</strong><span className="text-sm text-slate-600">pilih {g.minSelect}–{g.maxSelect}{g.minSelect > 0 && ' (wajib)'}</span>
              <span className="ml-auto text-sm text-slate-600">{g.productIds.length} produk</span>
              {can && <button className="btn btn-ghost" onClick={() => setLink(g)}>Atur produk</button>}</div>
            <ul className="my-2 divide-y divide-slate-100">
              {g.modifiers.map((m) => <li key={m.id} className="flex items-center gap-2 py-1">
                <span className={`mr-auto ${m.isActive ? '' : 'text-slate-400 line-through'}`}>{m.name} <span className="text-slate-600">+{rp(m.priceDelta)}</span></span>
                {can && <button className="btn btn-ghost" onClick={() => act(() => api.patch(`/menu/modifiers/${m.id}`, { isActive: !m.isActive }), m.isActive ? 'Modifier dinonaktifkan' : 'Modifier diaktifkan')}>{m.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>}</li>)}
              {g.modifiers.length === 0 && <li className="py-1 text-slate-500">Belum ada pilihan.</li>}
            </ul>
            {can && <div className="flex flex-wrap items-end gap-2">
              <input aria-label={`Nama pilihan ${g.name}`} className="inp" placeholder="Nama pilihan" value={f.name} onChange={(e) => setNm({ ...nm, [g.id]: { ...f, name: e.target.value } })} />
              <input aria-label={`Tambahan harga ${g.name}`} className="inp w-32" placeholder="+ harga (Rp)" inputMode="numeric" value={f.price} onChange={(e) => setNm({ ...nm, [g.id]: { ...f, price: e.target.value } })} />
              <button className="btn btn-primary" disabled={!f.name.trim()} onClick={async () => { if (await act(() => api.post(`/menu/modifier-groups/${g.id}/modifiers`, { name: f.name.trim(), priceDelta: num(f.price) }), 'Pilihan ditambahkan')) setNm({ ...nm, [g.id]: { name: '', price: '' } }); }}>Tambah pilihan</button></div>}
          </section>);
      })}
      {link && <LinkProducts group={link} groups={groups} cat={cat} onClose={() => setLink(null)} act={act} />}
    </div>
  );
}

function LinkProducts({ group, groups, cat, onClose, act }: { group: ModifierGroup; groups: ModifierGroup[]; cat: Catalog; onClose: () => void; act: Act }) {
  // PUT mengganti seluruh grup milik satu produk, jadi per produk kita hitung grup lengkapnya.
  const allGroups = groups;
  const [on, setOn] = useState<Set<string>>(new Set(group.productIds));
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setOn((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Modal title={`Produk untuk “${group.name}”`} onClose={onClose}>
      <div className="mb-3 max-h-80 space-y-1 overflow-y-auto">{cat.products.map((p) => <label key={p.id} className="flex items-center gap-2"><input type="checkbox" checked={on.has(p.id)} onChange={() => toggle(p.id)} />{p.name}</label>)}</div>
      <button className="btn btn-primary w-full" disabled={busy} onClick={async () => {
        setBusy(true);
        const changed = cat.products.filter((p) => on.has(p.id) !== group.productIds.includes(p.id));
        const ok = await act(async () => {
          for (const p of changed) {
            const ids = new Set(allGroups.filter((g) => g.productIds.includes(p.id)).map((g) => g.id));
            if (on.has(p.id)) ids.add(group.id); else ids.delete(group.id);
            await api.put(`/menu/products/${p.id}/modifier-groups`, { groupIds: [...ids] });
          }
        }, 'Produk diperbarui');
        setBusy(false);
        if (ok) onClose();
      }}>Simpan</button>
    </Modal>
  );
}

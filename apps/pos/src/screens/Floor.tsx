import { PointerEvent as RPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DiningTable, Layout, LayoutItemInput } from '@resto/api-client';
import { TABLE_SHAPE, TableShape, TableStatus, formatRupiah } from '@resto/shared';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/store';
import { isOffline, loadLayout } from '../offline/data';

const STATUS: Record<TableStatus, { label: string; cls: string; icon: string }> = {
  EMPTY: { label: 'Kosong', cls: 'bg-white border-emerald-500 text-emerald-800', icon: '○' },
  OCCUPIED: { label: 'Terisi', cls: 'bg-amber-100 border-amber-500 text-amber-900', icon: '●' },
  WAITING_PAYMENT: { label: 'Tagihan', cls: 'bg-sky-100 border-sky-600 text-sky-900', icon: '◆' },
  DISABLED: { label: 'Nonaktif', cls: 'bg-slate-200 border-slate-400 text-slate-500 opacity-70', icon: '✕' },
};
const SNAP = 10;
const toInput = (t: DiningTable): LayoutItemInput => ({ id: t.id, positionX: t.positionX, positionY: t.positionY, width: t.width, height: t.height, shape: t.shape });

export function Floor({ onOpenTable }: { onOpenTable: (t: DiningTable) => void }) {
  const { can, fail, notify, tick } = useApp();
  const [layout, setLayout] = useState<Layout | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, LayoutItemInput>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const offline = useApp((s) => s.conn) === 'offline' || isOffline();
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const editingRef = useRef(false);
  editingRef.current = editing;

  const layoutRef = useRef<Layout | null>(null);
  layoutRef.current = layout;
  const load = useCallback(async () => {
    try {
      const r = await loadLayout();
      const l = r.layout;
      setCachedAt(r.stale ? r.at : null);
      setLoadErr('');
      if (editingRef.current && layoutRef.current) {
        // Saat mode edit draft tidak boleh tertimpa; hanya beri tanda jika revision server berubah.
        if (layoutRef.current.revision !== l.revision) setStale(true);
        return;
      }
      setLayout(l);
    } catch (e) {
      setLoadErr(e instanceof ApiError || e instanceof Error ? e.message : 'Gagal memuat denah');
    }
  }, []);
  useEffect(() => { void load(); }, [load, tick, offline]);

  const areas = layout?.areas ?? [];
  const [areaId, setAreaId] = useState<string | null>(null);
  const activeArea = areas.find((a) => a.id === areaId) ?? areas[0] ?? null;
  const allTables = layout?.tables ?? [];
  // Satu kanvas per area; meja di area nonaktif disembunyikan (server memastikan semuanya nonaktif).
  const tables = areas.length > 1 && activeArea ? allTables.filter((t) => t.areaId === activeArea.id) : allTables.filter((t) => areas.some((a) => a.id === t.areaId) || areas.length === 0);
  const view = (t: DiningTable) => (editing && draft[t.id] ? { ...t, ...draft[t.id] } : t);

  const dirty = useMemo(() => editing && layout != null && layout.tables.some((t) => {
    const d = draft[t.id];
    return d && JSON.stringify(d) !== JSON.stringify(toInput(t));
  }), [editing, draft, layout]);

  const startEdit = () => {
    if (!layout) return;
    setDraft(Object.fromEntries(layout.tables.map((t) => [t.id, toInput(t)])));
    setEditing(true); setSelected(null); setStale(false); setConflict(false);
  };
  const cancelEdit = () => {
    if (dirty && !confirm('Buang perubahan layout yang belum disimpan?')) return;
    setEditing(false); setSelected(null); setStale(false); setConflict(false);
    void load();
  };
  const save = async () => {
    if (!layout) return;
    setSaving(true);
    try {
      const changed = layout.tables.map((t) => draft[t.id]).filter((d, i) => d && JSON.stringify(d) !== JSON.stringify(toInput(layout.tables[i])));
      const res = await api.put<Layout>('/tables/layout', { baseRevision: layout.revision, tables: changed });
      setLayout(res); setEditing(false); setSelected(null);
      notify('Layout tersimpan');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LAYOUT_CONFLICT') setConflict(true);
      else fail(e);
    } finally {
      setSaving(false);
    }
  };
  const reloadAfterConflict = async () => {
    setConflict(false); setStale(false); setEditing(false); setSelected(null);
    await load();
    notify('Layout dimuat ulang dari server. Ulangi perubahan Anda.');
  };

  // ===== kanvas =====
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const vt = tables.map(view);
  const canvasW = Math.max(900, ...vt.map((t) => t.positionX + t.width + 40));
  const canvasH = Math.max(520, ...vt.map((t) => t.positionY + t.height + 40));
  const scale = width / canvasW;

  const drag = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const onDown = (e: RPointerEvent, t: DiningTable) => {
    if (!editing) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const d = draft[t.id] ?? toInput(t);
    drag.current = { id: t.id, sx: e.clientX, sy: e.clientY, ox: d.positionX, oy: d.positionY };
    setSelected(t.id);
  };
  const onMove = (e: RPointerEvent) => {
    const g = drag.current;
    if (!g) return;
    const nx = Math.max(0, Math.round((g.ox + (e.clientX - g.sx) / scale) / SNAP) * SNAP);
    const ny = Math.max(0, Math.round((g.oy + (e.clientY - g.sy) / scale) / SNAP) * SNAP);
    setDraft((d) => ({ ...d, [g.id]: { ...d[g.id], positionX: nx, positionY: ny } }));
  };
  const patchSel = (p: Partial<LayoutItemInput>) => selected && setDraft((d) => ({ ...d, [selected]: { ...d[selected], ...p } }));
  const sel = selected ? draft[selected] : null;
  const selTable = selected ? tables.find((t) => t.id === selected) : null;

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-xl font-bold">{editing ? 'Edit Layout Meja' : 'Denah Meja'}</h2>
        {!editing && can('table.layout.edit') && <button className="btn btn-ghost" onClick={startEdit} disabled={!layout || offline} title={offline ? 'Edit layout butuh koneksi ke server' : ''}>✎ Edit layout{offline && ' (butuh online)'}</button>}
        {editing && (
          <>
            {dirty && <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-medium text-amber-900">● Belum disimpan</span>}
            <button className="btn btn-ghost" onClick={cancelEdit}>Batal</button>
            <button className="btn btn-primary" onClick={save} disabled={!dirty || saving}>{saving ? 'Menyimpan…' : 'Simpan layout'}</button>
          </>
        )}
      </div>

      {cachedAt && <p className="rounded-lg bg-amber-50 p-3 text-amber-900">Mode offline: denah dari penyimpanan perangkat (terakhir diperbarui {new Date(cachedAt).toLocaleTimeString('id-ID')}). Status meja dari tablet lain mungkin belum terlihat.</p>}
      {loadErr && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">⚠ {loadErr}. Mencoba lagi otomatis…</p>}
      {stale && !conflict && <p className="rounded-lg bg-amber-50 p-3 text-amber-900">Layout diubah dari perangkat lain. Jika Anda menyimpan, akan terjadi konflik.</p>}
      {conflict && (
        <div role="alert" className="flex items-center gap-3 rounded-lg bg-red-50 p-3 text-red-800">
          <span className="mr-auto">⚠ Konflik: layout sudah diubah pengguna lain. Muat ulang lalu ulangi perubahan.</span>
          <button className="btn btn-danger" onClick={reloadAfterConflict}>Muat ulang</button>
        </div>
      )}

      {areas.length > 1 && (
        <div role="tablist" aria-label="Area meja" className="flex flex-wrap gap-2">
          {areas.map((a) => {
            const busy = allTables.filter((t) => t.areaId === a.id && (t.status === 'OCCUPIED' || t.status === 'WAITING_PAYMENT')).length;
            const on = activeArea?.id === a.id;
            return (
              <button key={a.id} role="tab" aria-selected={on} className={`btn ${on ? 'btn-primary' : 'btn-ghost'}`} onClick={() => { setAreaId(a.id); setSelected(null); }}>
                {a.name}{busy > 0 && <span className="ml-2 rounded-full bg-amber-100 px-2 text-sm font-semibold text-amber-900" aria-label={`${busy} meja terisi`}>{busy}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div ref={wrapRef} className="card relative min-h-0 flex-1 overflow-auto">
        {!layout && !loadErr && <p className="p-6 text-slate-500">Memuat denah…</p>}
        {layout && tables.length === 0 && <p className="p-6 text-slate-500">Belum ada meja di area ini.</p>}
        <div style={{ width: canvasW * scale, height: canvasH * scale, position: 'relative', backgroundImage: editing ? 'radial-gradient(#cbd5e1 1px, transparent 1px)' : undefined, backgroundSize: editing ? `${SNAP * 2 * scale}px ${SNAP * 2 * scale}px` : undefined }}>
          {vt.map((t) => {
            const st = STATUS[t.status];
            const isSel = selected === t.id;
            return (
              <button
                key={t.id}
                aria-label={`Meja ${t.tableNumber} ${st.label}`}
                onPointerDown={(e) => onDown(e, t)}
                onPointerMove={onMove}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
                onClick={() => !editing && t.status !== 'DISABLED' && onOpenTable(t)}
                disabled={!editing && t.status === 'DISABLED'}
                style={{ left: t.positionX * scale, top: t.positionY * scale, width: t.width * scale, height: t.height * scale, touchAction: editing ? 'none' : 'auto' }}
                className={`absolute flex flex-col items-center justify-center border-2 text-center leading-tight shadow-sm ${st.cls} ${t.shape === 'ROUND' ? 'rounded-full' : 'rounded-xl'} ${editing ? 'cursor-move' : 'active:scale-95'} ${isSel ? 'ring-4 ring-sky-500' : ''}`}
              >
                <span className="font-bold" style={{ fontSize: Math.max(14, 24 * scale) }}>{t.tableNumber}</span>
                <span style={{ fontSize: Math.max(10, 13 * scale) }}>{st.icon} {st.label}</span>
                {!editing && t.activeOrderTotal != null && t.activeOrderTotal > 0 && <span style={{ fontSize: Math.max(10, 12 * scale) }}>{formatRupiah(t.activeOrderTotal)}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {editing && (
        <div className="card flex flex-wrap items-center gap-3 p-3">
          {sel && selTable ? (
            <>
              <strong>Meja {selTable.tableNumber}</strong>
              <label className="flex items-center gap-1">Bentuk
                <select className="rounded-lg border border-slate-300 p-2" value={sel.shape} onChange={(e) => patchSel({ shape: e.target.value as TableShape })}>
                  {TABLE_SHAPE.map((s) => <option key={s} value={s}>{s === 'ROUND' ? 'Bulat' : s === 'SQUARE' ? 'Persegi' : 'Persegi panjang'}</option>)}
                </select>
              </label>
              <Stepper label="Lebar" value={sel.width} onChange={(v) => patchSel({ width: v })} />
              <Stepper label="Tinggi" value={sel.height} onChange={(v) => patchSel({ height: v })} />
            </>
          ) : (
            <span className="text-slate-600">Seret meja untuk memindahkan. Pilih meja untuk mengubah bentuk/ukuran.</span>
          )}
        </div>
      )}
      {!editing && (
        <div className="flex flex-wrap gap-3 text-sm text-slate-700">
          {(Object.keys(STATUS) as TableStatus[]).map((s) => <span key={s} className={`rounded-full border-2 px-3 py-1 ${STATUS[s].cls}`}>{STATUS[s].icon} {STATUS[s].label}</span>)}
        </div>
      )}
    </div>
  );
}

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const clamp = (v: number) => Math.min(400, Math.max(40, v));
  return (
    <span className="flex items-center gap-1">{label}
      <button className="btn btn-ghost !min-h-10 !px-3" onClick={() => onChange(clamp(value - 10))}>−</button>
      <span className="w-10 text-center">{value}</span>
      <button className="btn btn-ghost !min-h-10 !px-3" onClick={() => onChange(clamp(value + 10))}>+</button>
    </span>
  );
}

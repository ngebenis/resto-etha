import { useCallback, useEffect, useState } from 'react';
import { formatRupiah } from '@resto/shared';
import { api, uuid } from '../lib/api';
import { useApp } from '../lib/store';
import { Modal, TextPrompt } from '../lib/ui';
import { prepareFile } from '../lib/attach';

interface Category { id: string; name: string; isActive: boolean; isSample: boolean; group: 'FOOD' | 'PETTY_CASH' }
interface Expense { id: string; date: string; categoryName: string; description: string; amount: number; source: 'CASH_DRAWER' | 'OTHER'; receiptRef: string | null; attachmentCount?: number; status: string; rejectReason: string | null; voidReason: string | null; createdByName: string; approvedByName: string | null }

const STATUS: Record<string, [string, string]> = {
  PENDING_APPROVAL: ['Menunggu persetujuan', 'bg-amber-100 text-amber-900'], APPROVED: ['Disetujui', 'bg-emerald-100 text-emerald-900'],
  REJECTED: ['Ditolak', 'bg-red-100 text-red-800'], VOIDED: ['Dibatalkan', 'bg-slate-200 text-slate-700'],
};
const SOURCE: Record<string, string> = { CASH_DRAWER: 'Kas laci shift', OTHER: 'Sumber lain (bukan laci)' };

export function ExpensesModal({ onClose }: { onClose: () => void }) {
  const { can, fail, notify, tick } = useApp();
  const canApprove = can('expense.approve');
  const [items, setItems] = useState<Expense[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [limit, setLimit] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [prompt, setPrompt] = useState<null | { kind: 'reject' | 'void'; id: string }>(null);
  const [f, setF] = useState({ categoryId: '', amount: '', description: '', source: 'CASH_DRAWER', date: '', receiptRef: '' });
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [viewId, setViewId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [e, c, s] = await Promise.all([
        api.get<Expense[]>(`/expenses${filter ? `?status=${filter}` : ''}`), api.get<Category[]>('/expenses/categories'), api.get<{ approvalLimit: number | null }>('/expenses/settings'),
      ]);
      setItems(e); setCats(c.filter((x) => x.isActive)); setLimit(s.approvalLimit);
    } catch (err) { fail(err); }
  }, [filter, fail]);
  useEffect(() => { void load(); }, [load, tick]);

  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); await load(); return true; } catch (e) { fail(e); return false; } };
  const amount = Number(f.amount.replace(/\D/g, ''));
  const valid = f.categoryId && amount > 0 && f.description.trim().length >= 3;

  const submit = async () => {
    setBusy(true);
    const id = uuid();
    const ok = await act(() => api.post('/expenses', {
      id, categoryId: f.categoryId, amount, description: f.description.trim(), source: f.source,
      ...(f.source === 'OTHER' && f.date ? { date: f.date } : {}), ...(f.receiptRef.trim() ? { receiptRef: f.receiptRef.trim() } : {}),
    }), 'Pengeluaran dicatat');
    if (ok && files.length) {
      // Pengeluaran sudah tersimpan; kegagalan unggah bukti tidak membatalkannya, bukti bisa ditambah lagi dari daftar.
      try { for (const file of files) await api.post(`/expenses/${id}/attachments`, { id: uuid(), ...(await prepareFile(file)) }); await load(); }
      catch (e) { fail(e); notify('Pengeluaran tersimpan, tetapi bukti gagal diunggah. Tambahkan lagi lewat tombol Bukti.'); }
    }
    setBusy(false);
    if (ok) { setF({ ...f, amount: '', description: '', receiptRef: '', date: '' }); setFiles([]); }
  };

  return (
    <Modal title="Pengeluaran" onClose={onClose} wide>
      <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
        Pengeluaran dari <strong>kas laci</strong> mengurangi uang yang seharusnya ada saat tutup shift. Pengeluaran sumber lain tidak memengaruhi kas shift.
        {limit === null ? ' Batas persetujuan belum diatur (semua langsung disetujui).' : ` Di atas ${formatRupiah(limit)} oleh non-penyetuju menunggu persetujuan.`}
      </p>

      <fieldset className="mb-4 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">Catat pengeluaran</legend>
        <select aria-label="Kategori" className="rounded-lg border border-slate-300 p-2" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
          <option value="">Pilih kategori…</option>
          {([['FOOD', '1. Biaya bahan makanan'], ['PETTY_CASH', '2. Biaya kas kecil']] as const).map(([g, label]) => (
            <optgroup key={g} label={label}>{cats.filter((c) => c.group === g).map((c) => <option key={c.id} value={c.id}>{c.name}{c.isSample ? ' (contoh)' : ''}</option>)}</optgroup>
          ))}
        </select>
        <input aria-label="Nominal" className="rounded-lg border border-slate-300 p-2" placeholder="Nominal (Rp)" inputMode="numeric" value={f.amount ? new Intl.NumberFormat('id-ID').format(amount) : ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <select aria-label="Sumber dana" className="rounded-lg border border-slate-300 p-2" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
          {Object.entries(SOURCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input aria-label="Keterangan" className="col-span-2 rounded-lg border border-slate-300 p-2 md:col-span-1" placeholder="Keterangan (min. 3 huruf)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <input aria-label="No. nota / bukti" className="rounded-lg border border-slate-300 p-2" placeholder="No. nota / bukti (opsional)" value={f.receiptRef} onChange={(e) => setF({ ...f, receiptRef: e.target.value })} />
        <label className="col-span-2 flex flex-col text-sm text-slate-600 md:col-span-3">Foto nota / bukti (opsional, maks 3 berkas)
          <input aria-label="Foto bukti" type="file" accept="image/*,application/pdf" multiple className="mt-1 rounded-lg border border-slate-300 p-2 text-base"
            onChange={(e) => { setFiles(Array.from(e.target.files ?? []).slice(0, 3)); }} />
          {files.length > 0 && <span className="mt-1 text-slate-500">{files.map((x) => x.name).join(', ')}</span>}
        </label>
        {f.source === 'OTHER'
          ? <input aria-label="Tanggal" type="date" className="rounded-lg border border-slate-300 p-2" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          : <span className="self-center text-sm text-slate-500">Tanggal: hari ini</span>}
        <button className="btn btn-primary col-span-2 md:col-span-3" disabled={!valid || busy} onClick={submit}>{busy ? 'Menyimpan…' : 'Simpan pengeluaran'}</button>
      </fieldset>

      <div className="mb-2 flex items-center gap-2">
        <label className="text-sm text-slate-600" htmlFor="exp-filter">Tampilkan</label>
        <select id="exp-filter" className="rounded-lg border border-slate-300 p-2" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Semua</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}
        </select>
        {canApprove && <button className="btn btn-ghost ml-auto !min-h-10 text-sm" onClick={() => setPrompt({ kind: 'reject', id: 'limit' })}>Atur batas persetujuan</button>}
      </div>

      <ul className="divide-y divide-slate-100">
        {items.length === 0 && <li className="p-3 text-slate-500">Belum ada pengeluaran.</li>}
        {items.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="mr-auto">
              <div className="font-semibold">{e.description} <span className={`ml-1 rounded-full px-2 py-0.5 text-xs ${STATUS[e.status]?.[1]}`}>{STATUS[e.status]?.[0] ?? e.status}</span></div>
              <div className="text-sm text-slate-600">
                {e.date} · {e.categoryName} · {SOURCE[e.source]} · oleh {e.createdByName}{e.receiptRef && ` · nota ${e.receiptRef}`}
                {e.rejectReason && ` · ditolak: ${e.rejectReason}`}{e.voidReason && ` · batal: ${e.voidReason}`}
              </div>
            </div>
            <strong className="tabular-nums">{formatRupiah(e.amount)}</strong>
            <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setViewId(e.id)}>Bukti{e.attachmentCount ? ` (${e.attachmentCount})` : ''}</button>
            {canApprove && e.status === 'PENDING_APPROVAL' && <>
              <button className="btn btn-primary !min-h-9 !px-3 text-sm" onClick={() => act(() => api.post(`/expenses/${e.id}/approve`), 'Pengeluaran disetujui')}>Setujui</button>
              <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setPrompt({ kind: 'reject', id: e.id })}>Tolak</button>
            </>}
            {canApprove && e.status === 'APPROVED' && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setPrompt({ kind: 'void', id: e.id })}>Batalkan</button>}
          </li>
        ))}
      </ul>

      <NonCashSection canVoid={canApprove} />
      {viewId && <AttachmentsModal expenseId={viewId} canRemove={canApprove} onClose={() => { setViewId(null); void load(); }} />}

      {prompt?.id === 'limit' && (
        <TextPrompt title="Batas persetujuan" label="Nominal batas (Rp), atau ketik 'off' untuk tanpa batas" confirmText="Simpan" minLength={1} initial={limit === null ? 'off' : String(limit)} onClose={() => setPrompt(null)}
          onSubmit={async (v) => {
            const t = v.trim().toLowerCase();
            const val = t === 'off' ? null : Number(t.replace(/\D/g, ''));
            if (val !== null && (!Number.isFinite(val) || t === '')) return;
            if (await act(() => api.put('/expenses/settings', { approvalLimit: val }), 'Batas persetujuan disimpan')) setPrompt(null);
          }} />
      )}
      {prompt && prompt.id !== 'limit' && (
        <TextPrompt title={prompt.kind === 'reject' ? 'Tolak pengeluaran' : 'Batalkan pengeluaran'} label="Alasan" confirmText={prompt.kind === 'reject' ? 'Tolak' : 'Batalkan'} onClose={() => setPrompt(null)}
          onSubmit={async (reason) => { if (await act(() => api.post(`/expenses/${prompt.id}/${prompt.kind}`, { reason }), prompt.kind === 'reject' ? 'Pengeluaran ditolak' : 'Pengeluaran dibatalkan')) setPrompt(null); }} />
      )}
    </Modal>
  );
}

interface NonCash { id: string; date: string; kind: string; description: string; quantity: number | null; amount: number; basis: string; status: string; voidReason: string | null; createdByName: string }
const NC_KIND: Record<string, string> = { EMPLOYEE_MEAL: 'Makan malam karyawan', FREE_CHARGE: 'Makanan free charge', FOOD_WASTE: 'Bahan/makanan terbuang' };

/** Biaya tanpa uang keluar, dicatat bernilai Rupiah. Tidak memengaruhi kas laci. */
function NonCashSection({ canVoid }: { canVoid: boolean }) {
  const { fail, notify, tick } = useApp();
  const [items, setItems] = useState<NonCash[]>([]);
  const [products, setProducts] = useState<{ id: string; name: string; price: number }[]>([]);
  const [f, setF] = useState({ kind: 'EMPLOYEE_MEAL', description: '', productId: '', quantity: '1', amount: '' });
  const [voidId, setVoidId] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const [n, c] = await Promise.all([api.get<NonCash[]>('/non-cash-costs'), api.get<{ products: { id: string; name: string; price: number }[] }>('/menu/catalog')]);
      setItems(n); setProducts(c.products);
    } catch (e) { fail(e); }
  }, [fail]);
  useEffect(() => { void load(); }, [load, tick]);
  const qty = Math.max(1, Number(f.quantity.replace(/\D/g, '')) || 1);
  const prod = products.find((p) => p.id === f.productId);
  const manual = Number(f.amount.replace(/\D/g, ''));
  const effective = manual > 0 ? manual : prod ? prod.price * qty : 0;
  const valid = effective > 0 && f.description.trim().length >= 3;
  const submit = async () => {
    try {
      await api.post('/non-cash-costs', { id: uuid(), kind: f.kind, description: f.description.trim(), quantity: qty, ...(f.productId ? { productId: f.productId } : {}), ...(manual > 0 ? { amount: manual } : {}) });
      notify('Biaya tercatat'); setF({ ...f, description: '', productId: '', quantity: '1', amount: '' }); await load();
    } catch (e) { fail(e); }
  };
  return (
    <section className="mt-6 border-t border-slate-200 pt-4">
      <h3 className="mb-1 text-lg font-bold">Biaya tanpa uang keluar</h3>
      <p className="mb-3 rounded-lg bg-slate-50 p-2 text-sm text-slate-700">Makan malam karyawan, makanan free charge, dan bahan terbuang. Dicatat bernilai Rupiah, <strong>tidak mengurangi kas laci</strong> dan tidak masuk total pengeluaran uang; dilaporkan terpisah. Pilih menu untuk memakai <em>harga jual</em>, atau isi nominal sendiri.</p>
      <fieldset className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">Catat biaya</legend>
        <select aria-label="Jenis biaya" className="rounded-lg border border-slate-300 p-2" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(NC_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Menu (opsional)" className="rounded-lg border border-slate-300 p-2" value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}><option value="">Tanpa menu (isi nominal)</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} ({formatRupiah(p.price)})</option>)}</select>
        <input aria-label="Jumlah porsi" className="rounded-lg border border-slate-300 p-2" placeholder="Jumlah porsi" inputMode="numeric" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
        <input aria-label="Nilai biaya (Rp)" className="rounded-lg border border-slate-300 p-2" placeholder={prod ? `Kosong = ${formatRupiah(prod.price * qty)} (harga jual)` : 'Nominal (Rp)'} inputMode="numeric" value={f.amount ? new Intl.NumberFormat('id-ID').format(manual) : ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <input aria-label="Catatan biaya" className="col-span-2 rounded-lg border border-slate-300 p-2 md:col-span-1" placeholder="Keterangan (min. 3 huruf)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <button className="btn btn-primary" disabled={!valid} onClick={submit}>Simpan biaya {effective > 0 ? `(${formatRupiah(effective)})` : ''}</button>
      </fieldset>
      <ul className="divide-y divide-slate-100">
        {items.length === 0 && <li className="p-3 text-slate-500">Belum ada catatan.</li>}
        {items.map((n) => (
          <li key={n.id} className={`flex flex-wrap items-center gap-2 py-2 ${n.status === 'VOIDED' ? 'text-slate-400 line-through' : ''}`}>
            <div className="mr-auto"><div className="font-semibold">{n.description}</div>
              <div className="text-sm">{n.date} · {NC_KIND[n.kind]}{n.quantity ? ` · ${n.quantity} porsi` : ''} · {n.basis === 'SELLING_PRICE' ? 'harga jual' : 'nominal manual'} · oleh {n.createdByName}{n.voidReason && ` · batal: ${n.voidReason}`}</div></div>
            <strong className="tabular-nums">{formatRupiah(n.amount)}</strong>
            {canVoid && n.status === 'POSTED' && <button className="btn btn-ghost !min-h-9 !px-3 text-sm" onClick={() => setVoidId(n.id)}>Batalkan</button>}
          </li>))}
      </ul>
      {voidId && <TextPrompt title="Batalkan catatan biaya" label="Alasan" confirmText="Batalkan" onClose={() => setVoidId(null)}
        onSubmit={async (reason) => { try { await api.post(`/non-cash-costs/${voidId}/void`, { reason }); notify('Catatan dibatalkan'); setVoidId(null); await load(); } catch (e) { fail(e); } }} />}
    </section>
  );
}

interface Att { id: string; filename: string; contentType: string; sizeBytes: number; createdByName: string }

/** Lihat, tambah, dan (approver) hapus lampiran bukti sebuah pengeluaran. */
function AttachmentsModal({ expenseId, canRemove, onClose }: { expenseId: string; canRemove: boolean; onClose: () => void }) {
  const { fail, notify } = useApp();
  const [list, setList] = useState<Att[]>([]);
  const [src, setSrc] = useState<Record<string, string>>({});
  const [rm, setRm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const l = await api.get<Att[]>(`/expenses/${expenseId}/attachments`);
      setList(l);
      for (const a of l) {
        if (src[a.id]) continue;
        const d = await api.get<{ contentType: string; dataBase64: string }>(`/expenses/attachments/${a.id}`);
        setSrc((p) => ({ ...p, [a.id]: `data:${d.contentType};base64,${d.dataBase64}` }));
      }
    } catch (e) { fail(e); }
  }, [expenseId, fail]);
  useEffect(() => { void load(); }, [load]);

  const add = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try { await api.post(`/expenses/${expenseId}/attachments`, { id: uuid(), ...(await prepareFile(file)) }); notify('Bukti ditambahkan'); await load(); }
    catch (e) { fail(e); }
    setBusy(false);
  };

  return (
    <Modal title="Bukti pengeluaran" onClose={onClose}>
      {list.length === 0 && <p className="mb-3 text-slate-500">Belum ada bukti.</p>}
      <ul className="mb-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        {list.map((a) => (
          <li key={a.id} className="rounded-xl border border-slate-200 p-2">
            {a.contentType === 'application/pdf'
              ? (src[a.id] ? <a className="text-blue-700 underline" href={src[a.id]} download={a.filename}>Unduh {a.filename}</a> : 'Memuat…')
              : (src[a.id] ? <img src={src[a.id]} alt={a.filename} className="max-h-72 w-full rounded-lg object-contain" /> : 'Memuat…')}
            <div className="mt-1 flex items-center text-sm text-slate-600">{a.filename} · {Math.round(a.sizeBytes / 1024)} KB · {a.createdByName}
              {canRemove && <button className="btn btn-ghost !min-h-8 !px-2 ml-auto text-sm" onClick={() => setRm(a.id)}>Hapus</button>}
            </div>
          </li>
        ))}
      </ul>
      {list.length < 3 && (
        <label className="flex flex-col text-sm text-slate-600">Tambah bukti (foto/PDF)
          <input aria-label="Tambah bukti" type="file" accept="image/*,application/pdf" disabled={busy} className="mt-1 rounded-lg border border-slate-300 p-2 text-base"
            onChange={(e) => { void add(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      )}
      {rm && <TextPrompt title="Hapus bukti" label="Alasan" confirmText="Hapus" onClose={() => setRm(null)}
        onSubmit={async (reason) => { try { await api.post(`/expenses/attachments/${rm}/remove`, { reason }); notify('Bukti dihapus'); setRm(null); await load(); } catch (e) { fail(e); } }} />}
    </Modal>
  );
}

import { useState } from 'react';
import { Modal, useAct, useLoad } from '../lib/ui';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

interface Role { id: string; code: string; name: string; isSystem: boolean; permissions: string[]; userCount: number }

export function Roles() {
  const me = useApp((s) => s.me)!;
  const [roles, reload] = useLoad<Role[]>('/roles');
  const [perms] = useLoad<string[]>('/permissions');
  const act = useAct(reload);
  const [edit, setEdit] = useState<Role | 'new' | null>(null);
  return (
    <div>
      <div className="mb-3 flex items-center"><h2 className="text-xl font-bold">Role & izin</h2><button className="btn btn-primary ml-auto" onClick={() => setEdit('new')}>+ Role baru</button></div>
      <p className="mb-3 text-sm text-slate-600">Perubahan izin berlaku segera. Anda hanya bisa memberi atau mencabut izin yang Anda miliki sendiri; selalu harus tersisa pengguna aktif yang bisa mengelola pengguna dan role.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {roles?.map((r) => (
          <div key={r.id} className="card p-4">
            <div className="flex items-baseline gap-2"><strong className="text-lg">{r.name}</strong><span className="font-mono text-xs text-slate-500">{r.code}</span>{r.isSystem && <span className="rounded bg-slate-200 px-1.5 text-xs">bawaan</span>}<span className="ml-auto text-sm text-slate-600">{r.userCount} pengguna</span></div>
            <p className="my-2 text-sm text-slate-600">{r.permissions.length} izin</p>
            <button className="btn btn-ghost" onClick={() => setEdit(r)}>Atur izin</button>
          </div>))}
      </div>
      {edit && <RoleForm role={edit === 'new' ? null : edit} all={perms ?? []} mine={me.permissions} onClose={() => setEdit(null)} act={act} />}
    </div>
  );
}

function RoleForm({ role, all, mine, onClose, act }: { role: Role | null; all: string[]; mine: string[]; onClose: () => void; act: ReturnType<typeof useAct> }) {
  const [code, setCode] = useState(''); const [name, setName] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const toggle = (p: string) => setSel((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const groups = all.reduce<Record<string, string[]>>((g, p) => { (g[p.split('.')[0]] ??= []).push(p); return g; }, {});
  const valid = role ? true : /^[A-Z][A-Z0-9_]{2,30}$/.test(code) && name.trim().length >= 2;
  return (
    <Modal title={role ? `Izin: ${role.name}` : 'Role baru'} onClose={onClose}>
      {!role && <>
        <label className="mb-2 block text-sm">Kode (HURUF_BESAR, mis. RUNNER)<input className="inp w-full" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></label>
        <label className="mb-2 block text-sm">Nama<input className="inp w-full" value={name} onChange={(e) => setName(e.target.value)} /></label></>}
      <div className="mb-3 max-h-80 space-y-2 overflow-y-auto">
        {Object.entries(groups).map(([g, ps]) => (
          <fieldset key={g}><legend className="text-sm font-semibold capitalize">{g}</legend>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">{ps.map((p) => {
              const can = mine.includes(p);
              return <label key={p} className={`flex items-center gap-2 text-sm ${can ? '' : 'opacity-50'}`} title={can ? '' : 'Anda tidak memiliki izin ini'}>
                <input type="checkbox" checked={sel.has(p)} disabled={!can && sel.has(p) === (role?.permissions.includes(p) ?? false)} onChange={() => toggle(p)} /><span className="font-mono">{p}</span></label>;
            })}</div></fieldset>))}
      </div>
      <button className="btn btn-primary w-full" disabled={!valid} onClick={async () => {
        const ok = await act(() => role ? api.put(`/roles/${role.id}/permissions`, { permissions: [...sel] }) : api.post('/roles', { code, name: name.trim(), permissions: [...sel] }), role ? 'Izin diperbarui' : 'Role dibuat');
        if (ok) onClose();
      }}>Simpan</button>
    </Modal>
  );
}

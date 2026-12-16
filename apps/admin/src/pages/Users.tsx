import { useState } from 'react';
import { Modal, useAct, useLoad } from '../lib/ui';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

interface User { id: string; username: string; fullName: string; isActive: boolean; locked: boolean; roles: string[] }
interface Role { id: string; code: string; name: string }

export function Users() {
  const me = useApp((s) => s.me)!;
  const [users, reload] = useLoad<User[]>('/users');
  const [roles] = useLoad<Role[]>('/roles');
  const act = useAct(reload);
  const [edit, setEdit] = useState<User | 'new' | null>(null);
  const [reset, setReset] = useState<User | null>(null);
  return (
    <div>
      <div className="mb-3 flex items-center"><h2 className="text-xl font-bold">Pengguna</h2><button className="btn btn-primary ml-auto" onClick={() => setEdit('new')}>+ Pengguna baru</button></div>
      <div className="card overflow-x-auto">
        <table className="w-full text-left"><thead className="border-b text-sm text-slate-600"><tr><th className="p-3">Username</th><th>Nama</th><th>Role</th><th>Status</th><th></th></tr></thead>
          <tbody>{users?.map((u) => (
            <tr key={u.id} className="border-b border-slate-100">
              <td className="p-3 font-mono">{u.username}</td><td>{u.fullName}</td><td>{u.roles.join(', ')}</td>
              <td>{u.isActive ? <span className="text-emerald-800">Aktif</span> : <span className="text-slate-500">Nonaktif</span>}{u.locked && <span className="ml-2 text-red-700">Terkunci</span>}</td>
              <td className="space-x-2 p-2 text-right">
                <button className="btn btn-ghost" onClick={() => setEdit(u)}>Ubah</button>
                <button className="btn btn-ghost" onClick={() => setReset(u)}>Reset password</button>
                <button className="btn btn-ghost" disabled={u.id === me.id && u.isActive} onClick={() => act(() => api.post(`/users/${u.id}/${u.isActive ? 'deactivate' : 'activate'}`), u.isActive ? 'Pengguna dinonaktifkan' : 'Pengguna diaktifkan')}>{u.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>
              </td></tr>))}</tbody></table>
      </div>
      {edit && <UserForm user={edit === 'new' ? null : edit} roles={roles ?? []} onClose={() => setEdit(null)} act={act} />}
      {reset && <ResetForm user={reset} onClose={() => setReset(null)} act={act} />}
    </div>
  );
}

type Act = ReturnType<typeof useAct>;

function UserForm({ user, roles, onClose, act }: { user: User | null; roles: Role[]; onClose: () => void; act: Act }) {
  const [username, setU] = useState(''); const [full, setF] = useState(user?.fullName ?? ''); const [pw, setPw] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set(user?.roles ?? []));
  const toggle = (c: string) => setSel((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  const valid = full.trim().length >= 2 && sel.size > 0 && (user || (/^[a-z0-9._-]{3,40}$/.test(username) && pw.length >= 8));
  return (
    <Modal title={user ? `Ubah ${user.username}` : 'Pengguna baru'} onClose={onClose}>
      {!user && <label className="mb-2 block text-sm">Username (huruf kecil/angka)<input className="inp w-full" value={username} onChange={(e) => setU(e.target.value)} autoCapitalize="none" /></label>}
      <label className="mb-2 block text-sm">Nama lengkap<input className="inp w-full" value={full} onChange={(e) => setF(e.target.value)} /></label>
      {!user && <label className="mb-2 block text-sm">Password awal (min. 8, bukan yang mudah ditebak)<input className="inp w-full" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></label>}
      <fieldset className="mb-3"><legend className="text-sm">Role</legend>
        <div className="grid grid-cols-2 gap-1">{roles.map((r) => <label key={r.id} className="flex items-center gap-2"><input type="checkbox" checked={sel.has(r.code)} onChange={() => toggle(r.code)} />{r.name}</label>)}</div></fieldset>
      {user && <p className="mb-2 text-sm text-slate-600">Mengubah role mengeluarkan pengguna dari semua perangkat.</p>}
      <button className="btn btn-primary w-full" disabled={!valid} onClick={async () => {
        const ok = await act(() => user ? api.patch(`/users/${user.id}`, { fullName: full.trim(), roleCodes: [...sel] }) : api.post('/users', { username, fullName: full.trim(), password: pw, roleCodes: [...sel] }), user ? 'Pengguna diperbarui' : 'Pengguna dibuat');
        if (ok) onClose();
      }}>Simpan</button>
    </Modal>
  );
}

function ResetForm({ user, onClose, act }: { user: User; onClose: () => void; act: Act }) {
  const [pw, setPw] = useState('');
  return (
    <Modal title={`Reset password ${user.username}`} onClose={onClose}>
      <p className="mb-2 text-sm text-slate-600">Berikan password sementara melalui kanal aman. Semua sesi pengguna ini dicabut.</p>
      <input className="inp mb-3 w-full" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" placeholder="Password baru (min. 8)" />
      <button className="btn btn-primary w-full" disabled={pw.length < 8} onClick={async () => { if (await act(() => api.post(`/users/${user.id}/reset-password`, { newPassword: pw }), 'Password direset')) onClose(); }}>Reset</button>
    </Modal>
  );
}

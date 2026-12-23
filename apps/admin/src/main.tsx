import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, errMsg } from './lib/api';
import { useApp } from './lib/store';
import { Toast } from './lib/ui';
import { Audit } from './pages/Audit';
import { Devices } from './pages/Devices';
import { Menu } from './pages/Menu';
import { Printers } from './pages/Printers';
import { Recipes } from './pages/Recipes';
import { Reports } from './pages/Reports';
import { Roles } from './pages/Roles';
import { Tables } from './pages/Tables';
import { Bank } from './pages/Bank';
import { Consignment } from './pages/Consignment';
import { Stations } from './pages/Stations';
import { Expenses } from './pages/Expenses';
import { ExpenseCategories } from './pages/ExpenseCategories';
import { Users } from './pages/Users';
import './index.css';

function Login() {
  const login = useApp((s) => s.login);
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState('');
  return (
    <form className="card mx-auto mt-24 w-full max-w-sm space-y-3 p-6" onSubmit={async (e) => { e.preventDefault(); try { await login(u, p); } catch (x) { setErr(errMsg(x)); } }}>
      <img src="/logo.png" alt="Santiga Seafood Abeng" className="h-16 w-auto" />
      <h1 className="text-2xl font-bold">Santiga Seafood Abeng — Admin</h1>
      <input className="inp w-full" placeholder="Username" value={u} onChange={(e) => setU(e.target.value)} autoCapitalize="none" />
      <input className="inp w-full" placeholder="Password" type="password" value={p} onChange={(e) => setP(e.target.value)} />
      {err && <p role="alert" className="text-red-700">⚠ {err}</p>}
      <button className="btn btn-primary w-full">Masuk</button>
    </form>
  );
}

const TABS = [
  ['users', 'Pengguna', 'user.manage', Users],
  ['roles', 'Role & izin', 'role.manage', Roles],
  ['devices', 'Perangkat', 'device.manage', Devices],
  ['menu', 'Menu & modifier', 'menu.view', Menu],
  ['stations', 'Stasiun dapur', 'menu.manage', Stations],
  ['recipes', 'Resep', 'inventory.view', Recipes],
  ['tables', 'Meja', 'table.view', Tables],
  ['printers', 'Printer', 'printer.manage', Printers],
  ['bank', 'Kas & Bank', 'bank.view', Bank],
  ['consignment', 'Titipan', 'consignment.record', Consignment],
  ['expenses', 'Pengeluaran', 'expense.create', Expenses],
  ['expcat', 'Kategori biaya', 'expense.approve', ExpenseCategories],
  ['audit', 'Audit log', 'audit.view', Audit],
  ['reports', 'Laporan', 'report.view', Reports],
] as const;

function Shell() {
  const { me, can, logout } = useApp();
  const tabs = TABS.filter((t) => can(t[2]));
  const [tab, setTab] = useState<string>('');
  const cur = tabs.find((t) => t[0] === tab) ?? tabs[0];
  useEffect(() => { void api.get('/auth/me').catch(() => undefined); }, []);
  const Page = cur?.[3];
  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <img src="/logo.png" alt="Santiga Seafood Abeng" className="mr-3 h-9 w-auto" /><strong className="mr-4 text-lg">Admin</strong>
        <nav className="flex gap-1" role="tablist">{tabs.map((t) => <button key={t[0]} role="tab" aria-selected={cur?.[0] === t[0]} className={`btn ${cur?.[0] === t[0] ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(t[0])}>{t[1]}</button>)}</nav>
        <span className="ml-auto text-sm text-slate-600">{me?.fullName}</span>
        <button className="btn btn-ghost" onClick={() => logout()}>Keluar</button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        {Page ? <Page /> : <p className="card p-6 text-slate-600">Akun ini tidak punya izin untuk modul admin.</p>}
      </main>
    </div>
  );
}

function App() {
  const { me, booting, boot } = useApp();
  useEffect(() => { void boot(); }, [boot]);
  if (booting) return null;
  return <>{me ? <Shell /> : <Login />}<Toast /></>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

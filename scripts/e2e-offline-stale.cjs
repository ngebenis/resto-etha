/* E2E lencana antrean tertahan >30 menit (butuh POS :5173, DB segar; skrip memulai/mematikan API sendiri). Berbasis e2e-offline: butuh POS dev (:5173) berjalan + PostgreSQL dengan DB demo (npm run db:reset).
 * Skrip ini MENJALANKAN dan MEMATIKAN proses API sendiri (benar-benar putus koneksi server).
 * Jalankan: node scripts/e2e-offline.cjs [direktori-screenshot] */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
const API = 'http://localhost:3000/api/v1';

let proc = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function startApi() {
  proc = spawn('node', ['--require', 'ts-node/register/transpile-only', 'src/main.ts'], {
    cwd: path.join(__dirname, '../apps/api'), env: { ...process.env, LOGIN_RATE_PER_MIN: '1000' }, stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${API}/health`)).ok) return; } catch { /* belum siap */ } await sleep(500); }
  throw new Error('API tidak siap');
}
async function stopApi() {
  if (!proc) return;
  const p = proc; proc = null;
  await new Promise((r) => { p.once('exit', r); p.kill('SIGTERM'); });
  for (let i = 0; i < 40; i++) { try { await fetch(`${API}/health`); await sleep(250); } catch { return; } }
  throw new Error('API masih hidup');
}
async function apiLogin(u) {
  const r = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo123', deviceName: 'e2e', deviceKind: 'POS' }) })).json();
  assert.ok(r.success, JSON.stringify(r));
  return r.data.accessToken;
}
const call = async (tok, m, p, body) => (await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: body ? JSON.stringify(body) : undefined })).json();

(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    await startApi();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir');
    await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
    await page.getByRole('button', { name: /^Meja 5B Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    await page.getByRole('button', { name: '← Denah' }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
    await stopApi();
    await page.getByText(/Offline/).first().waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: /^Meja 3A Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    await page.getByRole('button', { name: /Nasi Putih/ }).first().click();
    await page.getByRole('button', { name: '← Denah' }).click();
    const badge = page.getByRole('button', { name: 'Status sinkronisasi' });
    await page.getByText(/Offline · \d+ antrean/).waitFor();
    assert.ok(!(await badge.innerText()).includes('tertahan'));
    log('antrean baru: lencana biasa "Offline · N antrean", tanpa peringatan tertahan');

    // ubah umur operasi di IndexedDB menjadi 31 menit lalu, muat ulang
    const aged = await page.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open('resto-pos');
      r.onerror = () => rej(r.error);
      r.onsuccess = () => {
        const d = r.result; const t = d.transaction('outbox', 'readwrite'); const s = t.objectStore('outbox'); let n = 0;
        s.openCursor().onsuccess = (e) => { const c = e.target.result; if (c) { const v = c.value; v.created_at_local = Date.now() - 31 * 60 * 1000; c.update(v); n++; c.continue(); } };
        t.oncomplete = () => { d.close(); res(n); };
      };
    }));
    assert.ok(aged > 0, 'harus ada operasi di outbox');
    await page.reload();
    await page.getByText(/antrean tertahan >30 mnt/).waitFor({ timeout: 20000 });
    assert.ok((await badge.getAttribute('class')).includes('bg-red-600'));
    log(`${aged} operasi berumur 31 menit: lencana merah "⚠ N antrean tertahan >30 mnt"`);

    await startApi();
    await page.getByText(/tertahan/).waitFor({ state: 'detached', timeout: 60000 });
    log('server kembali & sinkron: peringatan tertahan hilang');
  } finally { await browser.close(); await stopApi(); }
})().catch((e) => { console.error(e); process.exit(1); });

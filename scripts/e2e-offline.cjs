/* E2E offline (Fase 6): butuh POS dev (:5173) berjalan + PostgreSQL dengan DB demo (npm run db:reset).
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
    page.on('pageerror', (e) => { console.error('PAGEERROR', e); });
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir');
    await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
    log('kasir login online; denah & menu ter-cache');
    // buka layar order sekali agar katalog (menu+harga) tersimpan di perangkat, lalu kembali
    await page.getByRole('button', { name: /^Meja 5B Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    await page.getByRole('button', { name: '← Denah' }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();

    // ===== putuskan server =====
    await stopApi();
    await page.getByText(/Offline/).first().waitFor({ timeout: 20000 });
    log('proses API dimatikan; POS menampilkan status Offline');
    await page.screenshot({ path: `${shots}/off-01-floor-offline.png` });

    // ===== order offline di meja 4 =====
    await page.getByRole('button', { name: /^Meja 3A Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    for (const n of ['Cumi Saus Padang', 'Cumi Saus Padang', 'Nasi Putih']) await page.getByRole('button', { name: new RegExp(n) }).first().click();
    await page.getByText('Rp95.000').first().waitFor();
    await page.getByText('(estimasi)').waitFor();
    assert.ok(await page.getByRole('button', { name: /Kirim ke dapur/ }).isDisabled());
    assert.ok(await page.getByRole('button', { name: /^Bayar/ }).isDisabled());
    log('order meja 4 dibuat offline: total estimasi Rp95.000; kirim-dapur & bayar dinonaktifkan');
    await page.screenshot({ path: `${shots}/off-02-order-offline.png` });

    // reload saat offline: data harus tetap ada (IndexedDB)
    await page.reload();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: /^Meja 3A Terisi/ }).waitFor();
    log('reload saat offline: sesi, denah, dan order lokal tetap ada; meja 4 tampil Terisi');
    await page.getByRole('button', { name: /^Meja 3A Terisi/ }).click();
    await page.getByText('Rp95.000').first().waitFor();
    await page.getByRole('button', { name: '← Denah' }).click();

    // order kedua offline di meja 6 (akan bentrok), dan Es Teh (harga akan berubah)
    await page.getByRole('button', { name: /^Meja 4A Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    await page.getByRole('button', { name: 'Minuman' }).click();
    await page.getByRole('button', { name: /Es Teh/ }).click();
    await page.getByRole('button', { name: '← Denah' }).click();
    await page.getByRole('button', { name: /^Meja 4B Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    await page.getByRole('button', { name: 'Minuman' }).click();
    await page.getByRole('button', { name: /Es Teh/ }).click();
    await page.getByRole('button', { name: '← Denah' }).click();
    await page.getByText(/antrean/).first().waitFor();
    log('order offline meja 6 dan meja 7 (Es Teh) dibuat; lencana antrean tampil');

    // ===== server kembali, tetapi tablet ditahan offline agar tablet lain bisa mendahului =====
    await ctx.setOffline(true);
    await startApi();
    const mgr = await apiLogin('manager');
    const kas = await apiLogin('kasir');
    const cat = (await call(mgr, 'GET', '/menu/catalog')).data;
    const esTeh = cat.products.find((p) => p.name === 'Es Teh');
    const oldPrice = esTeh.price;
    await call(mgr, 'PATCH', `/menu/products/${esTeh.id}`, { price: oldPrice + 1000 });
    const lay = (await call(kas, 'GET', '/tables/layout')).data;
    const t6 = lay.tables.find((t) => t.tableNumber === 6);
    const other = await call(kas, 'POST', '/orders', { id: crypto.randomUUID(), tableId: t6.id });
    assert.ok(other.success, JSON.stringify(other));
    log(`tablet lain membuka meja 6 duluan; manager menaikkan Es Teh ${oldPrice} → ${oldPrice + 1000}`);

    await ctx.setOffline(false);
    // meja 4 harus tersinkron; meja 6 konflik
    await page.getByText(/Sync error/).waitFor({ timeout: 40000 });
    log('sinkronisasi berjalan otomatis; muncul "Sync error" untuk konflik meja 6');
    await page.getByRole('button', { name: 'Status sinkronisasi' }).click();
    await page.getByText(/TABLE_OCCUPIED|sudah terisi|terisi/i).first().waitFor();
    await page.screenshot({ path: `${shots}/off-03-sync-conflict.png` });

    // verifikasi server: order meja 4 persis 1 (idempotent), item benar
    const orders = (await call(kas, 'GET', '/orders?status=OPEN')).data;
    const list = Array.isArray(orders) ? orders : orders.items ?? [];
    const o4 = list.filter((o) => o.tableNumber === 4);
    assert.equal(o4.length, 1, 'meja 4 harus punya tepat 1 order');
    const full4 = (await call(kas, 'GET', `/orders/${o4[0].id}`)).data;
    assert.equal(full4.total, 95000);
    assert.equal(full4.items.filter((i) => i.status !== 'CANCELLED').reduce((s, i) => s + i.quantity, 0), 3);
    const o7 = list.filter((o) => o.tableNumber === 7);
    assert.equal(o7.length, 1);
    const full7 = (await call(kas, 'GET', `/orders/${o7[0].id}`)).data;
    assert.equal(full7.items[0].priceFlag, 'OFFLINE_PRICE_DIFFERS');
    assert.equal(full7.items[0].unitPrice, oldPrice, 'harga yang dilihat kasir dihormati');
    log(`server: meja 4 tepat 1 order Rp95.000 (idempotent); meja 7 memakai harga lama ${oldPrice} + penanda OFFLINE_PRICE_DIFFERS`);

    // ===== selesaikan konflik: pilih meja lain =====
    await page.getByRole('button', { name: 'Pilih meja lain' }).click();
    await page.getByRole('button', { name: '12', exact: true }).click();
    await page.getByText(/Tidak ada antrean/).waitFor({ timeout: 30000 });
    const o12 = ((await call(kas, 'GET', '/orders?status=OPEN')).data);
    const l12 = (Array.isArray(o12) ? o12 : o12.items ?? []).filter((o) => o.tableNumber === 12);
    assert.equal(l12.length, 1);
    log('konflik diselesaikan dengan memindahkan ke meja 12; antrean kosong; server punya 1 order di meja 12');
    await page.screenshot({ path: `${shots}/off-04-resolved.png` });
    await page.getByRole('button', { name: 'Tutup' }).click();

    // kembalikan harga demo
    await call(mgr, 'PATCH', `/menu/products/${esTeh.id}`, { price: oldPrice });
    console.log(`\nSEMUA ${step} LANGKAH E2E OFFLINE LULUS`);
  } finally {
    await browser.close();
    await stopApi().catch(() => {});
  }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

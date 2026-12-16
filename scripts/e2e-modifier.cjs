/* E2E pemilih modifier di POS: API (:3000) + POS (:5173) berjalan, DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(token, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const login = await call(null, 'POST', '/auth/login', { username: 'owner', password: 'owner123', deviceName: 'e2e-modifier', deviceKind: 'ADMIN' }).catch(() => null);
  assert.ok(login, 'login owner gagal (sesuaikan payload login)');
  const t = login.accessToken;
  const g = await call(t, 'POST', '/menu/modifier-groups', { name: 'Level Pedas', minSelect: 1, maxSelect: 1 });
  await call(t, 'POST', `/menu/modifier-groups/${g.id}/modifiers`, { name: 'Sedang', priceDelta: 0 });
  await call(t, 'POST', `/menu/modifier-groups/${g.id}/modifiers`, { name: 'Pedas Banget', priceDelta: 2000 });
  const cat = await call(t, 'GET', '/menu/catalog');
  const pid = cat.products.find((p) => p.name === 'Cumi Saus Padang').id;
  await call(t, 'PUT', `/menu/products/${pid}/modifier-groups`, { groupIds: [g.id] });
  log('grup "Level Pedas" (wajib 1) dibuat dan dihubungkan ke Cumi Saus Padang');

  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    await page.getByRole('button', { name: /Cumi Saus Padang/ }).first().click();
    const confirm = page.getByRole('button', { name: /Lengkapi pilihan wajib/ });
    await confirm.waitFor(); assert.ok(await confirm.isDisabled());
    await page.screenshot({ path: `${shots}/mod-01-picker.png` });
    log('pemilih muncul; tombol tambah nonaktif sebelum pilihan wajib diisi');
    await page.getByRole('radio', { name: /Pedas Banget/ }).click();
    await page.getByRole('button', { name: /Tambah · Rp47\.000/ }).click();
    await page.getByText('+ Pedas Banget').waitFor();
    await page.getByText('Rp47.000').first().waitFor();
    log('item masuk dengan modifier, harga Rp47.000');
    await page.getByRole('button', { name: /Cumi Saus Padang/ }).first().click();
    await page.getByRole('radio', { name: /Sedang/ }).click();
    await page.getByRole('button', { name: /Tambah · Rp45\.000/ }).click();
    await page.getByText('Rp92.000').first().waitFor();
    log('pilihan berbeda menjadi baris terpisah; total Rp92.000');
    await page.screenshot({ path: `${shots}/mod-02-cart.png` });
    await page.getByRole('button', { name: /Kirim ke dapur/ }).click();
    await page.getByText(/Terkirim ke dapur/).waitFor();
    log('terkirim ke dapur tanpa penolakan MODIFIER_REQUIRED');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

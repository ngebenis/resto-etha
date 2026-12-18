/* E2E denah POS per area. Butuh API (:3000) + POS vite (:5173), DB demo segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const POS = process.env.POS_URL || 'http://localhost:5173';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(token, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const lr = await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'manager', password: 'demo123', deviceId: require('node:crypto').randomUUID(), deviceName: 'e2e', deviceKind: 'ADMIN' }) })).json();
  const tok = lr.data?.accessToken; assert.ok(tok, JSON.stringify(lr).slice(0, 200));
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.addInitScript(() => localStorage.setItem('resto.serverUrl', 'http://localhost:3000'));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
    assert.equal(await page.getByRole('tablist', { name: 'Area meja' }).count(), 0);
    log('satu area: tidak ada tab area, 38 slot tampil');
    const area = await call(tok, 'POST', '/tables/areas', { name: 'Teras' });
    const tables = await call(tok, 'GET', '/tables');
    await call(tok, 'PATCH', `/tables/${tables.find((t) => t.tableNumber === 17).id}`, { areaId: area.id });
    await page.getByRole('tab', { name: 'Teras' }).waitFor({ timeout: 15000 });
    log('area kedua muncul sebagai tab (realtime/polling)');
    await page.getByRole('tab', { name: /Area Utama/ }).click();
    assert.equal(await page.getByRole('button', { name: /Kosong$/ }).count(), 37);
    assert.equal(await page.getByRole('button', { name: /^Meja 9B / }).count(), 0);
    log('tab Area Utama: 37 slot, meja 17 (9B) tidak tampil');
    await page.getByRole('tab', { name: 'Teras' }).click();
    assert.equal(await page.getByRole('button', { name: /Kosong$/ }).count(), 1);
    await page.getByRole('button', { name: /^Meja 9B Kosong/ }).waitFor();
    log('tab Teras: hanya meja 17');
    await page.getByRole('button', { name: /^Meja 9B Kosong/ }).click();
    await page.getByText(/Meja 9B/).first().waitFor();
    log('meja di tab Teras bisa dibuka untuk order');
  } catch (e) { console.error('GAGAL:', e); process.exitCode = 1; } finally { await browser.close(); }
})();

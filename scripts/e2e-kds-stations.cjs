/* E2E KDS per stasiun: order campuran -> dua tiket; tab stasiun memfilter. API (:3000) + KDS (:5174), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const KDS = process.env.KDS_URL || 'http://localhost:5174';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(token, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const lr = await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kasir', password: 'demo123', deviceId: randomUUID(), deviceName: 'k', deviceKind: 'POS' }) })).json();
  const tok = lr.data.accessToken;
  const cat = await call(tok, 'GET', '/menu/catalog'); const tables = await call(tok, 'GET', '/tables');
  const pid = (n) => cat.products.find((p) => p.name === n).id;
  const orderId = randomUUID();
  await call(tok, 'POST', '/orders', { id: orderId, tableId: tables.find((t) => t.tableNumber === 5).id });
  await call(tok, 'POST', `/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: pid('Cumi Saus Padang'), quantity: 1 }, { id: randomUUID(), productId: pid('Es Teh'), quantity: 2 }] });
  await call(tok, 'POST', `/orders/${orderId}/send`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.addInitScript(() => localStorage.setItem('resto.serverUrl', 'http://localhost:3000'));
    await page.goto(KDS);
    await page.getByPlaceholder('Username').fill('dapur'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByText('2 tiket').waitFor();
    log('tab "Semua": 2 tiket (satu per stasiun) untuk meja 5');
    await page.getByRole('tab', { name: 'Dapur Minuman' }).click();
    await page.getByText('1 tiket').waitFor();
    assert.equal(await page.getByText('Cumi Saus Padang').count(), 0);
    await page.getByText('Es Teh').first().waitFor();
    log('tab Dapur Minuman: hanya Es Teh');
    await page.getByRole('tab', { name: 'Dapur Utama' }).click();
    await page.getByText('Cumi Saus Padang').first().waitFor();
    assert.equal(await page.getByText('Es Teh').count(), 0);
    log('tab Dapur Utama: hanya Cumi Saus Padang');
    await page.reload();
    await page.getByRole('tab', { name: 'Dapur Utama', selected: true }).waitFor({ timeout: 8000 });
    log('pilihan stasiun diingat setelah muat ulang');
  } catch (e) { console.error('GAGAL:', e); process.exitCode = 1; } finally { await browser.close(); }
})();

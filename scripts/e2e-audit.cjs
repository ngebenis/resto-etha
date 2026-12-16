/* E2E UI audit log di admin: API (:3000) + admin (:5175), DB demo segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const shots = process.argv[2] || '/tmp';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(t, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const k = (await call(null, 'POST', '/auth/login', { username: 'kasir', password: 'demo123', deviceName: 'Tablet Kasir', deviceKind: 'POS' })).accessToken;
  const cat = await call(k, 'GET', '/menu/catalog'); const tables = await call(k, 'GET', '/tables');
  const orderId = crypto.randomUUID();
  await call(k, 'POST', '/orders', { id: orderId, tableId: tables[2].id });
  await call(k, 'POST', `/orders/${orderId}/items`, { items: [{ id: crypto.randomUUID(), productId: cat.products.find((p) => p.name === 'Es Teh').id, quantity: 2 }] });
  await call(k, 'POST', `/orders/${orderId}/send`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Menu & modifier' }).waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Audit log' }).count(), 0);
    log('kasir tidak melihat tab Audit log');
    await page.getByRole('button', { name: 'Keluar' }).click();
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Audit log' }).click();
    await page.getByRole('cell', { name: /Dikirim ke dapur/ }).first().waitFor();
    await page.getByRole('cell', { name: /Order dibuat/ }).first().waitFor();
    await page.screenshot({ path: `${shots}/audit-01-list.png` });
    log('daftar menampilkan aksi order (dibuat, item ditambahkan, dikirim ke dapur) dengan pelaku & perangkat');
    await page.getByLabel('Jenis aksi').selectOption('order.sent_to_kitchen');
    await page.getByRole('cell', { name: /Order dibuat/ }).first().waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('row').filter({ hasText: 'order.sent_to_kitchen' }).count(), 1);
    log('filter jenis aksi "Dikirim ke dapur" hanya menyisakan 1 baris');
    await page.getByRole('button', { name: 'Detail' }).click();
    await page.getByText(/"items": 1/).waitFor();
    await page.screenshot({ path: `${shots}/audit-02-detail.png` });
    log('detail memperlihatkan metadata JSON');
    await page.getByLabel('Jenis aksi').selectOption('');
    await page.getByLabel('Cari teks').fill('tidak-ada-teks-ini');
    await page.getByText('Tidak ada catatan pada filter ini.').waitFor();
    log('pencarian tanpa hasil menampilkan keadaan kosong');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

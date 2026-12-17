/* E2E stok modifier di admin (nonaktif bawaan). API (:3000) + admin (:5175), DB segar. Master data via API. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const call = async (t, m, p, b) => (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const t = (await call(null, 'POST', '/auth/login', { username: 'owner', password: 'owner123', deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'ADMIN' })).data.accessToken;
  await call(t, 'POST', '/inventory/ingredients', { name: 'Cumi e2e', baseUnit: 'g' });
  const g = (await call(t, 'POST', '/menu/modifier-groups', { name: 'Porsi', minSelect: 0, maxSelect: 2 })).data;
  await call(t, 'POST', `/menu/modifier-groups/${g.id}/modifiers`, { name: 'Tambah cumi', priceDelta: 15000 });
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 1400 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept());
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Resep', exact: true }).click();
    await page.getByText('NONAKTIF', { exact: true }).waitFor();
    log('stok modifier tampil NONAKTIF secara bawaan');
    await page.locator('tr', { hasText: 'Tambah cumi' }).getByRole('button', { name: 'Atur' }).click();
    await page.getByLabel('Bahan modifier').selectOption({ label: 'Cumi e2e' });
    await page.getByLabel('Jumlah modifier').fill('100');
    await page.getByRole('group', { name: /Efek stok modifier/ }).getByRole('button', { name: 'Simpan' }).click();
    await page.getByText('Aturan stok modifier disimpan').waitFor();
    await page.getByText('+100 g Cumi e2e').waitFor();
    log('aturan "+100 g Cumi" tersimpan walau fitur nonaktif');
    await page.getByRole('button', { name: 'Aktifkan stok modifier' }).click();
    await page.getByText('Stok modifier diaktifkan').waitFor();
    await page.getByText('AKTIF', { exact: true }).waitFor();
    log('diaktifkan owner; lencana AKTIF');
    await page.getByRole('button', { name: 'Nonaktifkan stok modifier' }).click();
    await page.getByText('NONAKTIF', { exact: true }).waitFor();
    log('dinonaktifkan kembali');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

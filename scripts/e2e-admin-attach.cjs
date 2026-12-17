/* E2E lihat lampiran bukti di admin. API (:3000) + admin (:5175), DB segar. Lampiran dibuat via API. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const call = async (m, p, b, t) => (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const t = (await call('POST', '/auth/login', { username: 'kasir', password: 'demo123', deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'POS' })).data.accessToken;
  const cats = (await call('GET', '/expenses/categories', null, t)).data;
  const mk = async (desc) => { const id = crypto.randomUUID(); await call('POST', '/expenses', { id, categoryId: cats[0].id, description: desc, amount: 15000, source: 'OTHER' }, t); return id; };
  const withAtt = await mk('Dengan bukti'); await mk('Tanpa bukti');
  await call('POST', `/expenses/${withAtt}/attachments`, { id: crypto.randomUUID(), filename: 'nota.png', contentType: 'image/png', dataBase64: PNG }, t);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Pengeluaran', exact: true }).click();
    await page.getByRole('cell', { name: 'Tanpa bukti' }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Bukti (0)' }).isDisabled());
    log('daftar tampil; tombol Bukti nonaktif jika tanpa lampiran');
    await page.getByLabel('Hanya yang ada bukti').check().catch(() => page.getByText('Hanya yang ada bukti').click());
    assert.equal(await page.getByRole('cell', { name: 'Tanpa bukti' }).count(), 0);
    log('filter hanya yang ada bukti');
    await page.getByRole('button', { name: 'Bukti (1)' }).click();
    await page.locator('img[alt="nota.png"]').waitFor();
    log('gambar bukti tampil di admin');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

/* E2E uang keluar laci di admin. API (:3000) + admin (:5175), DB segar. Shift dibuka via API. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const call = async (m, p, b, t) => (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const t = (await call('POST', '/auth/login', { username: 'kasir', password: 'demo123', deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'POS' })).data.accessToken;
  await call('POST', '/cash-sessions/open', { openingCash: 500000 }, t);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept('salah input'));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Kas & Bank', exact: true }).click();
    await page.getByLabel('Jenis uang keluar').selectOption('OWNER_WITHDRAWAL');
    await page.getByLabel('Nominal uang keluar').fill('100000');
    await page.getByLabel('Keterangan uang keluar').fill('Tarik owner');
    await page.getByRole('button', { name: 'Catat', exact: true }).last().click();
    await page.getByRole('cell', { name: 'Tarik owner' }).waitFor();
    log('penarikan owner Rp100.000 tercatat');
    await page.getByLabel('Nominal uang keluar').fill('9999999');
    await page.getByLabel('Keterangan uang keluar').fill('Terlalu besar');
    await page.getByRole('button', { name: 'Catat', exact: true }).last().click();
    await page.getByText(/tidak cukup|kas/i).first().waitFor();
    assert.equal(await page.getByRole('cell', { name: 'Terlalu besar' }).count(), 0);
    log('melebihi kas laci ditolak');
    await page.getByRole('button', { name: 'Batalkan', exact: true }).last().click();
    await page.getByText('Uang keluar dibatalkan').waitFor();
    log('pembatalan berhasil');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

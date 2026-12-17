/* E2E antrean persetujuan kas di admin. API (:3000) + admin (:5175), DB segar. Permintaan dibuat kasir via API. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const call = async (m, p, b, t) => (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
const login = async (u, p) => (await call('POST', '/auth/login', { username: u, password: p, deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'POS' })).data.accessToken;
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const owner = await login('owner', 'owner123'); const kasir = await login('kasir', 'demo123');
  await call('POST', '/cash/settings', { limit: 100000 }, owner);
  const sid = (await call('POST', '/cash-sessions/open', { openingCash: 500000 }, kasir)).data.id
    ?? (await call('GET', '/cash-sessions/current', null, kasir)).data.id;
  const mk = async (desc, amount) => call('POST', '/cash/outs', { id: crypto.randomUUID(), cashSessionId: sid, kind: 'OWNER_WITHDRAWAL', amount, description: desc }, kasir);
  assert.equal((await mk('Tarik besar A', 200000)).data.status, 'PENDING_APPROVAL');
  assert.equal((await mk('Tarik besar B', 150000)).data.status, 'PENDING_APPROVAL');
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 1200 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept('tidak sesuai'));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Kas & Bank', exact: true }).click();
    await page.getByRole('cell', { name: 'Tarik besar A' }).waitFor();
    log('dua permintaan menunggu tampil di antrean');
    const rowA = page.locator('tr', { hasText: 'Tarik besar A' });
    await rowA.getByRole('button', { name: 'Setujui' }).click();
    await page.getByText('Permintaan disetujui').waitFor();
    await rowA.getByText(/Disetujui/).waitFor();
    log('permintaan A disetujui');
    const rowB = page.locator('tr', { hasText: 'Tarik besar B' });
    await rowB.getByRole('button', { name: 'Tolak' }).click();
    await rowB.getByText(/Ditolak: tidak sesuai/).waitFor();
    log('permintaan B ditolak dengan alasan');
    const cur = (await call('GET', '/cash-sessions/current', null, kasir)).data;
    assert.equal(cur.expectedCash, 300000);
    log('kas seharusnya 500.000 - 200.000 = 300.000 (hanya yang disetujui)');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

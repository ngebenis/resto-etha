/* E2E valuasi stok/HPP: POS (opname dengan harga opsional) + dashboard admin (metode valuasi, nilai stok, laporan HPP).
 * API (:3000) + POS (:5173) + admin (:5175), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const POS = process.env.POS_URL || 'http://localhost:5173';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const call = async (t, m, p, b) => { const j = await (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json(); assert.ok(j.success, `${m} ${p}: ${JSON.stringify(j)}`); return j.data; };
const login = async (u, p) => (await call(null, 'POST', '/auth/login', { username: u, password: p, deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'POS' })).accessToken;
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const mgr = await login('manager', 'demo123');
  const a = await call(mgr, 'POST', '/inventory/ingredients', { name: 'Cumi harga', baseUnit: 'kg' });
  const b = await call(mgr, 'POST', '/inventory/ingredients', { name: 'Kerang tanpa harga', baseUnit: 'kg' });
  const browser = await chromium.launch();
  try {
    // ---- POS: opname, harga opsional ----
    const pos = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true })).newPage();
    pos.on('pageerror', (e) => console.error('PAGEERROR', e));
    await pos.goto(POS);
    await pos.getByPlaceholder('Username').fill('manager'); await pos.getByPlaceholder('Password').fill('demo123');
    await pos.getByRole('button', { name: 'Masuk', exact: true }).click();
    await pos.getByRole('button', { name: /^Stok/ }).click();
    await pos.getByRole('button', { name: 'Stock opname' }).click();
    await pos.getByLabel('Hitungan Cumi harga').fill('10');
    await pos.getByLabel('Harga Cumi harga').fill('80000');
    await pos.getByLabel('Hitungan Kerang tanpa harga').fill('5');
    await pos.getByRole('button', { name: /Simpan opname \(2 bahan\)/ }).click();
    await pos.getByText('Stock opname tersimpan').waitFor();
    log('opname dari POS: Cumi dengan harga Rp80.000/kg, Kerang tanpa harga (tidak wajib) → tersimpan');

    // ---- Admin ----
    const ad = await (await browser.newContext({ viewport: { width: 1400, height: 1500 } })).newPage();
    ad.on('pageerror', (e) => console.error('PAGEERROR', e));
    ad.on('dialog', (d) => d.accept());
    await ad.goto(ADMIN);
    await ad.getByPlaceholder('Username').fill('owner'); await ad.getByPlaceholder('Password').fill('owner123');
    await ad.getByRole('button', { name: 'Masuk', exact: true }).click();
    await ad.getByRole('tab', { name: 'Resep', exact: true }).click();
    await ad.getByText('Rata-rata bergerak', { exact: true }).first().waitFor();
    const row = ad.locator('tr', { hasText: 'Cumi harga' });
    await row.getByText('Rp800.000').first().waitFor();
    await ad.locator('tr', { hasText: 'Kerang tanpa harga' }).getByText(/belum ada harga/).waitFor();
    log('admin: metode bawaan Rata-rata bergerak; Cumi bernilai Rp800.000; Kerang ditandai "belum ada harga" (bukan Rp0 tersembunyi)');
    await ad.getByRole('button', { name: /Ganti ke FIFO/ }).click();
    await ad.getByText('Metode valuasi: FIFO', { exact: false }).first().waitFor();
    await ad.locator('h3', { hasText: 'Valuasi stok dan HPP' }).getByText(/FIFO/).waitFor();
    log('owner mengganti metode ke FIFO; lencana berubah');
    await call(await login('owner', 'owner123'), 'GET', '/inventory/costing').then((c) => assert.equal(c.method, 'FIFO'));

    await ad.getByRole('tab', { name: 'Laporan', exact: true }).click();
    await ad.getByRole('tab', { name: 'HPP & nilai stok' }).click();
    await ad.getByText('Nilai stok saat ini').waitFor();
    await ad.getByText('FIFO', { exact: false }).first().waitFor();
    await ad.getByText('⚠ Sebagian belum diisi').waitFor();
    log('laporan "HPP & nilai stok" tampil dengan metode FIFO dan penanda harga belum lengkap');
    const [dl] = await Promise.all([ad.waitForEvent('download'), ad.getByRole('button', { name: /PDF/ }).first().click()]);
    assert.ok(/laporan-cogs-.*\.pdf$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    log(`unduh PDF laporan HPP: ${dl.suggestedFilename()}`);

    // manager tidak bisa mengganti metode
    await ad.getByRole('button', { name: 'Keluar' }).click();
    await ad.getByPlaceholder('Username').fill('manager'); await ad.getByPlaceholder('Password').fill('demo123');
    await ad.getByRole('button', { name: 'Masuk', exact: true }).click();
    await ad.getByRole('tab', { name: 'Resep', exact: true }).click();
    await ad.getByText('Valuasi stok dan HPP').waitFor();
    assert.equal(await ad.getByRole('button', { name: /^Ganti ke/ }).count(), 0);
    log('manager melihat nilai stok tetapi tidak ada tombol ganti metode (hanya owner)');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

/* E2E unduh CSV dan slip gaji di admin. API (:3000) + admin (:5175), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(t, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const lr = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'owner123', deviceId: '33333333-3333-4333-8333-333333333333', deviceName: 'e2e', deviceKind: 'ADMIN' }) })).json();
  const tok = lr.data.accessToken;
  const e = await call(tok, 'POST', '/employees', { fullName: 'Budi Pelayan', position: 'Pelayan', dailyWage: 100000, mealAllowance: 15000 });
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  await call(tok, 'POST', '/attendance', { id: crypto.randomUUID(), employeeId: e.id, date: today });
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })).newPage();
    page.on('pageerror', (e2) => console.error('PAGEERROR', e2));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Laporan', exact: true }).click();
    await page.getByRole('tab', { name: 'Gaji', exact: true }).click();
    await page.getByRole('cell', { name: 'Budi Pelayan' }).waitFor();
    let [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Unduh CSV' }).click()]);
    const csvPath = '/tmp/gaji.csv'; await dl.saveAs(csvPath);
    const csv = fs.readFileSync(csvPath, 'utf8');
    assert.ok(csv.startsWith('\uFEFF') && csv.includes('Budi Pelayan') && csv.includes('Laporan Gaji'));
    log(`unduh CSV laporan gaji (${dl.suggestedFilename()}): BOM + data karyawan`);
    await page.getByLabel('Karyawan untuk slip').selectOption({ label: 'Budi Pelayan' });
    [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Unduh slip gaji/ }).click()]);
    const pdfPath = '/tmp/slip.pdf'; await dl.saveAs(pdfPath);
    assert.equal(fs.readFileSync(pdfPath).subarray(0, 4).toString(), '%PDF');
    assert.match(dl.suggestedFilename(), /^slip-gaji-budi-pelayan-/);
    log(`unduh slip gaji PDF (${dl.suggestedFilename()})`);
  } finally { await browser.close(); }
})().catch((err) => { console.error('GAGAL', err); process.exit(1); });

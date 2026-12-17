/* E2E ekspor PDF/Excel/CSV dari laporan POS (browser). API (:3000) + POS (:5173), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const POS = process.env.POS_URL || 'http://localhost:5173';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const API = process.env.API_URL || 'http://localhost:3000/api/v1';
    const lg = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'owner123' }) })).json();
    const tok = lg.data.accessToken ?? lg.data.token;
    const ce = await fetch(`${API}/employees`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ fullName: 'Karyawan Uji Ekspor', dailyWage: 100000, mealAllowance: 10000 }) });
    const ceBody = await ce.text(); assert.equal(ce.status, 200, ceBody);
    const emp = JSON.parse(ceBody).data;
    const at = await fetch(`${API}/attendance`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ id: require('node:crypto').randomUUID(), employeeId: emp.id }) });
    assert.equal(at.status, 200, await at.text());
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, acceptDownloads: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: 'Laporan' }).click();
    await page.getByRole('tab', { name: 'Penjualan' }).click();
    for (const [label, ext, magic] of [['PDF', 'pdf', '%PDF'], ['Excel', 'xlsx', 'PK'], ['CSV', 'csv', null]]) {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: label, exact: true }).click()]);
      assert.ok(dl.suggestedFilename().endsWith(`.${ext}`), dl.suggestedFilename());
      const buf = fs.readFileSync(await dl.path());
      assert.ok(buf.length > 20);
      if (magic) assert.equal(buf.subarray(0, magic.length).toString('latin1'), magic);
      else assert.ok(buf.toString('utf8').includes(','));
      log(`unduh ${label}: ${dl.suggestedFilename()} (${buf.length} byte)`);
    }
    await page.getByRole('tab', { name: 'Gaji' }).click();
    await page.getByRole('button', { name: 'Slip PDF' }).first().waitFor({ timeout: 8000 }).catch(() => {});
    const slipBtn = page.getByRole('button', { name: 'Slip PDF' }).first();
    if (await slipBtn.count()) {
      const [dl] = await Promise.all([page.waitForEvent('download'), slipBtn.click()]);
      assert.ok(/^slip-gaji-.*\.pdf$/.test(dl.suggestedFilename()), dl.suggestedFilename());
      assert.equal(fs.readFileSync(await dl.path()).subarray(0, 4).toString('latin1'), '%PDF');
      log(`unduh slip gaji: ${dl.suggestedFilename()}`);
    } else assert.fail('tombol Slip PDF tidak ditemukan');
    const kasir = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await kasir.goto(POS);
    await kasir.getByPlaceholder('Username').fill('kasir'); await kasir.getByPlaceholder('Password').fill('demo123');
    await kasir.getByRole('button', { name: 'Masuk', exact: true }).click();
    await kasir.getByRole('button', { name: 'Keluar' }).waitFor();
    assert.equal(await kasir.getByRole('button', { name: 'Laporan' }).count(), 0);
    log('kasir tidak punya akses laporan/ekspor (izin report.view)');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

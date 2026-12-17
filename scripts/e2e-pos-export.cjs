/* E2E ekspor PDF/Excel/CSV dari laporan POS (browser). API (:3000) + POS (:5173), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const POS = process.env.POS_URL || 'http://localhost:5173';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true, acceptDownloads: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('manager'); await page.getByPlaceholder('Password').fill('demo123');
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
    const kasir = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await kasir.goto(POS);
    await kasir.getByPlaceholder('Username').fill('kasir'); await kasir.getByPlaceholder('Password').fill('demo123');
    await kasir.getByRole('button', { name: 'Masuk', exact: true }).click();
    await kasir.getByRole('button', { name: 'Keluar' }).waitFor();
    assert.equal(await kasir.getByRole('button', { name: 'Laporan' }).count(), 0);
    log('kasir tidak punya akses laporan/ekspor (izin report.view)');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

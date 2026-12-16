/* E2E kelola stasiun dapur di admin. API (:3000) + admin (:5175), DB segar. */
const { chromium } = require('playwright');
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Stasiun dapur', exact: true }).click();
    await page.getByRole('cell', { name: /Dapur Utama/ }).waitFor();
    log('stasiun bawaan tampil dan terkunci');
    await page.getByLabel('Nama stasiun baru').fill('Bakar');
    await page.getByRole('button', { name: 'Tambah', exact: true }).click();
    await page.getByRole('cell', { name: 'Bakar', exact: true }).waitFor();
    log('stasiun Bakar ditambahkan');
    const row = page.locator('tbody tr').nth(1);
    await row.getByRole('button', { name: 'Ubah nama' }).click();
    await row.getByLabel('Nama stasiun').fill('Bakar Api');
    await row.getByRole('button', { name: 'Simpan' }).click();
    await page.getByRole('cell', { name: 'Bakar Api' }).waitFor();
    log('diganti nama menjadi Bakar Api');
    await page.locator('tr').filter({ hasText: 'Bakar Api' }).getByRole('button', { name: 'Nonaktifkan' }).click();
    await page.locator('tr').filter({ hasText: 'Bakar Api' }).getByText('Nonaktif', { exact: true }).waitFor();
    log('stasiun dinonaktifkan');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL', e); process.exit(1); });

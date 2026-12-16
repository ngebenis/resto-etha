/* E2E kelola kategori biaya di admin. API (:3000) + admin (:5175), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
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
    await page.getByRole('tab', { name: 'Kategori biaya', exact: true }).click();
    await page.getByRole('cell', { name: 'Es batu', exact: true }).waitFor();
    await page.getByRole('cell', { name: 'Belanja bahan makanan (tunai)' }).waitFor();
    log('kategori bawaan tampil per kelompok');
    await page.getByLabel('Nama kategori baru').fill('Sayur pasar');
    await page.getByLabel('Kelompok kategori baru').selectOption('FOOD');
    await page.getByRole('button', { name: 'Tambah', exact: true }).click();
    await page.getByRole('cell', { name: 'Sayur pasar' }).waitFor();
    log('kategori baru "Sayur pasar" di kelompok bahan makanan');
    await page.getByLabel('Nama kategori baru').fill('sayur PASAR');
    await page.getByRole('button', { name: 'Tambah', exact: true }).click();
    await page.getByText(/sudah ada/i).first().waitFor();
    log('nama ganda ditolak');
    await page.getByLabel('Kelompok Es batu').selectOption('FOOD');
    await page.getByText('Kelompok diubah').waitFor();
    log('kelompok Es batu diubah');
    const row = page.locator('tr').filter({ has: page.getByLabel('Kelompok Arang') });
    await row.getByRole('button', { name: 'Nonaktifkan' }).click();
    await row.getByText('Nonaktif').waitFor();
    log('Arang dinonaktifkan');
    await row.getByRole('button', { name: 'Ubah nama' }).click();
    await row.getByLabel('Nama kategori').fill('Arang kayu');
    await row.getByRole('button', { name: 'Simpan' }).click();
    await page.getByRole('cell', { name: 'Arang kayu' }).waitFor();
    log('nama diubah menjadi Arang kayu');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL', e); process.exit(1); });

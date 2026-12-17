/* E2E lampiran bukti pengeluaran: API (:3000) + POS (:5173), DB demo segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const POS = process.env.POS_URL || 'http://localhost:5173';
// PNG 1x1 valid
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir');
    await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: 'Keluar' }).waitFor();
    await page.getByRole('button', { name: '○ Buka shift' }).click();
    await page.getByRole('textbox', { name: /Saldo kas awal/ }).fill('100000');
    await page.getByRole('button', { name: 'Buka shift', exact: true }).click();
    await page.getByText('Shift dibuka').waitFor();

    await page.getByRole('button', { name: 'Pengeluaran', exact: true }).click();
    await page.getByLabel('Kategori').selectOption({ label: 'BBM (contoh)' });
    await page.getByLabel('Nominal').fill('20000');
    await page.getByLabel('Keterangan').fill('Bensin genset');
    await page.getByLabel('Foto bukti').setInputFiles({ name: 'nota.png', mimeType: 'image/png', buffer: PNG });
    await page.getByRole('button', { name: 'Simpan pengeluaran' }).click();
    await page.getByRole('button', { name: 'Bukti (1)' }).waitFor();
    log('pengeluaran disimpan bersama 1 foto nota (diperkecil jadi JPEG di klien)');

    await page.getByRole('button', { name: 'Bukti (1)' }).click();
    await page.locator('img[alt="nota.jpg"]').waitFor();
    assert.ok((await page.locator('img[alt="nota.jpg"]').getAttribute('src')).startsWith('data:image/jpeg;base64,'));
    log('bukti tampil di penampil');
    assert.equal(await page.getByRole('button', { name: 'Hapus', exact: true }).count(), 0, 'kasir tidak boleh menghapus');
    log('kasir tidak melihat tombol Hapus');

    await page.getByLabel('Tambah bukti').setInputFiles({ name: 'nota2.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%test\n') });
    await page.getByText('nota2.pdf').first().waitFor();
    log('PDF ditambahkan dari penampil');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

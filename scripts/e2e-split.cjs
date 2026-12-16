/* E2E split/merge bill per item (UI): API (:3000) + POS (:5173) berjalan, DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept());
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();

    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).click();
    await page.getByText('Pilih menu').waitFor();
    for (const n of ['Cumi Saus Padang', 'Nasi Putih']) await page.getByRole('button', { name: new RegExp(n) }).first().click();
    await page.getByRole('button', { name: 'Minuman' }).click();
    await page.getByRole('button', { name: /Es Teh/ }).first().click();
    await page.getByText('Rp55.000').first().waitFor(); // 45.000 + 5.000 + 5.000
    await page.getByRole('button', { name: /Kirim ke dapur/ }).click();
    await page.getByText(/Terkirim ke dapur/).waitFor();
    log('order meja 1: Cumi + Nasi + Es Teh = Rp55.000, terkirim ke dapur');

    await page.getByRole('button', { name: /Pisah tagihan/ }).click();
    await page.getByRole('checkbox').nth(1).check(); await page.getByRole('checkbox').nth(2).check();
    await page.getByText('Rp10.000').first().waitFor();
    await page.screenshot({ path: `${shots}/split-01-modal.png` });
    await page.getByRole('button', { name: 'Pisahkan', exact: true }).click();
    await page.getByText(/Tagihan baru #/).waitFor();
    await page.getByText('Rp45.000').first().waitFor();
    await page.getByText('Tagihan lain di meja ini:').waitFor();
    log('dipisah: tagihan asal Rp45.000 (Cumi), tagihan baru Rp10.000 (Nasi + Es Teh), pindah antar tagihan tersedia');

    await page.getByRole('button', { name: /← Denah/ }).click();
    await page.getByRole('button', { name: /^Meja 1 / }).click();
    await page.getByText('Meja 1: pilih tagihan').waitFor();
    await page.screenshot({ path: `${shots}/split-02-choose.png` });
    log('meja dengan 2 tagihan menampilkan pemilih tagihan');
    await page.getByRole('button', { name: /Rp10\.000/ }).click();
    await page.getByRole('button', { name: /Gabung tagihan/ }).click();
    await page.getByRole('button', { name: /^Meja 1 · #/ }).click();
    await page.getByText('Tagihan digabung').waitFor();
    await page.getByText('Rp55.000').first().waitFor();
    log('digabung kembali: satu tagihan Rp55.000 di meja 1');
    await page.screenshot({ path: `${shots}/split-03-merged.png` });
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

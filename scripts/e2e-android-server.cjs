/* E2E pengaturan alamat server untuk build Android. Browser disimulasikan sebagai aplikasi native (window.androidBridge),
 * jadi ini menguji logika alamat server di bundel web yang sama dengan APK, BUKAN APK di perangkat/emulator.
 * Butuh API (:3000) + POS vite (:5173), DB demo segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const POS = process.env.POS_URL || 'http://localhost:5173';
const shots = process.argv[2] || '/tmp';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.addInitScript(() => { window.androidBridge = { postMessage() {} }; });
    await page.goto(POS);
    await page.getByLabel('Alamat server').waitFor();
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    assert.ok(await page.getByRole('button', { name: 'Masuk', exact: true }).isDisabled());
    await page.screenshot({ path: `${shots}/android-01-server.png` });
    log('aplikasi native tanpa alamat server: kolom alamat terbuka dan tombol Masuk nonaktif');
    await page.getByLabel('Alamat server').fill('192.0.2.1:3000');
    await page.getByRole('button', { name: /Simpan & hubungkan/ }).click();
    await page.getByRole('alert').filter({ hasText: /Tidak dapat terhubung/ }).waitFor({ timeout: 15000 });
    log('alamat yang tidak bisa dijangkau ditolak dengan pesan jelas dan tidak disimpan');
    await page.getByLabel('Alamat server').fill('localhost:3000');
    await page.getByRole('button', { name: /Simpan & hubungkan/ }).click();
    await page.getByLabel('Alamat server').waitFor({ state: 'detached' }); // halaman dimuat ulang setelah menyimpan
    await page.getByPlaceholder('Username').fill('kasir');
    await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('resto.serverUrl')), 'http://localhost:3000');
    log('alamat valid (dinormalisasi ke http://localhost:3000) disimpan; login dan denah meja berjalan lewat alamat itu');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

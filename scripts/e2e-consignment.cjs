/* E2E titipan krupuk: API (:3000) + POS (:5173) berjalan, DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const POS = process.env.POS_URL || 'http://localhost:5173';
async function login(browser, user, pw = 'demo123') {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', e));
  await page.goto(POS);
  await page.getByPlaceholder('Username').fill(user);
  await page.getByPlaceholder('Password').fill(pw);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await page.getByRole('button', { name: 'Keluar' }).waitFor();
  return page;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const mgr = await login(browser, 'manager');
    await mgr.getByRole('button', { name: 'Titipan', exact: true }).click();
    await mgr.getByLabel('Nama penitip baru').fill('Pak Krupuk');
    await mgr.getByRole('button', { name: 'Tambah penitip' }).click();
    await mgr.getByText('Utang ke penitip').waitFor();
    log('manager menambah penitip Pak Krupuk');

    const kasir = await login(browser, 'kasir');
    await kasir.getByRole('button', { name: '○ Buka shift' }).click();
    await kasir.getByRole('textbox', { name: /Saldo kas awal/ }).fill('100000');
    await kasir.getByRole('button', { name: 'Buka shift', exact: true }).click();
    await kasir.getByText('Shift dibuka').waitFor();
    await kasir.getByRole('button', { name: 'Titipan', exact: true }).click();
    assert.equal(await kasir.getByLabel('Nama penitip baru').count(), 0, 'kasir tidak boleh menambah penitip');
    await kasir.getByLabel('Penitip', { exact: true }).selectOption({ label: 'Pak Krupuk' });
    await kasir.getByLabel('Nilai titipan (Rp)').fill('50000');
    assert.equal(await kasir.getByRole('button', { name: 'Simpan', exact: true }).isDisabled(), true, 'bukti QRIS wajib');
    await kasir.getByLabel('Bukti QRIS').fill('QR-2024-001');
    await kasir.getByRole('button', { name: 'Simpan', exact: true }).click();
    await kasir.getByText('QRIS titipan dicatat').waitFor();
    await kasir.getByText('Rp50.000').first().waitFor();
    log('kasir mencatat QRIS titipan Rp50.000 dengan bukti; saldo utang tampil');

    await kasir.getByLabel('Jenis titipan').selectOption('CASH_PAID');
    await kasir.getByLabel('Nilai titipan (Rp)').fill('30000');
    await kasir.getByRole('button', { name: 'Simpan', exact: true }).click();
    await kasir.getByText('Pembayaran ke penitip dicatat').waitFor();
    log('kasir membayar tunai Rp30.000 ke penitip dari laci');

    await kasir.getByLabel('Nilai titipan (Rp)').fill('40000');
    await kasir.getByRole('button', { name: 'Simpan', exact: true }).click();
    await kasir.getByText(/melebihi utang titipan/i).waitFor();
    log('pembayaran melebihi saldo ditolak');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL', e); process.exit(1); });

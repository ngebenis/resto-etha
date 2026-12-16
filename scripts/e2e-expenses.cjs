/* E2E pengeluaran & laporan (Fase 9): API (:3000) + POS (:5173) berjalan, DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';

async function login(browser, user) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', e));
  await page.goto(POS);
  await page.getByPlaceholder('Username').fill(user);
  await page.getByPlaceholder('Password').fill('demo123');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await page.getByRole('button', { name: 'Keluar' }).waitFor();
  return page;
}

(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const kasir = await login(browser, 'kasir');
    assert.equal(await kasir.getByRole('button', { name: 'Laporan' }).count(), 0, 'kasir tidak boleh melihat Laporan');
    log('kasir tidak melihat tombol Laporan');

    await kasir.getByRole('button', { name: '○ Buka shift' }).click();
    await kasir.getByRole('textbox', { name: /Saldo kas awal/ }).fill('100000');
    await kasir.getByRole('button', { name: 'Buka shift', exact: true }).click();
    await kasir.getByText('Shift dibuka').waitFor();
    await kasir.getByRole('button', { name: 'Tutup', exact: true }).last().click().catch(() => undefined);

    await kasir.getByRole('button', { name: 'Pengeluaran', exact: true }).click();
    await kasir.getByText('Belum ada pengeluaran').waitFor();
    await kasir.getByLabel('Kategori').selectOption({ label: 'BBM (contoh)' });
    await kasir.getByLabel('Nominal').fill('20000');
    await kasir.getByLabel('Keterangan').fill('Bensin genset');
    await kasir.getByRole('button', { name: 'Simpan pengeluaran' }).click();
    await kasir.getByText('Bensin genset').waitFor();
    await kasir.getByText('Disetujui').first().waitFor();
    log('pengeluaran laci Rp20.000 (BBM) dicatat & langsung disetujui (batas belum diatur)');
    await kasir.getByLabel('Jenis biaya').selectOption('EMPLOYEE_MEAL');
    await kasir.getByLabel('Menu (opsional)').selectOption({ label: 'Nasi Putih (Rp5.000)' });
    await kasir.getByLabel('Jumlah porsi').fill('8');
    await kasir.getByLabel('Catatan biaya').fill('Makan malam karyawan');
    await kasir.getByRole('button', { name: /Simpan biaya \(Rp40\.000\)/ }).click();
    await kasir.locator('li').filter({ hasText: 'Makan malam karyawan' }).waitFor();
    await kasir.getByText(/8 porsi · harga jual/).waitFor();
    log('biaya makan malam karyawan 8 porsi = Rp40.000 (harga jual) tercatat tanpa mengurangi kas laci');
    await kasir.screenshot({ path: `${shots}/exp-01-expenses.png` });
    await kasir.getByRole('button', { name: 'Tutup', exact: true }).last().click();

    await kasir.getByRole('button', { name: '● Shift terbuka' }).click();
    await kasir.getByText('Pengeluaran dari laci').waitFor();
    await kasir.getByText('Rp80.000').first().waitFor();
    log('shift: kas seharusnya Rp80.000 (100.000 − pengeluaran 20.000)');
    await kasir.screenshot({ path: `${shots}/exp-02-shift.png` });
    await kasir.getByRole('button', { name: 'Tutup', exact: true }).last().click();

    const mgr = await login(browser, 'manager');
    await mgr.getByRole('button', { name: 'Pengeluaran', exact: true }).click();
    await mgr.getByRole('button', { name: 'Atur batas persetujuan' }).click();
    await mgr.getByRole('textbox').last().fill('10000');
    await mgr.getByRole('button', { name: 'Simpan', exact: true }).click();
    await mgr.getByText(/Di atas Rp10\.000/).waitFor();
    log('manager mengatur batas persetujuan Rp10.000');
    await mgr.getByRole('button', { name: 'Tutup', exact: true }).last().click();

    await kasir.reload();
    await kasir.getByRole('button', { name: 'Pengeluaran', exact: true }).click();
    await kasir.getByLabel('Kategori').selectOption({ label: 'Pengamen (contoh)' });
    await kasir.getByLabel('Sumber dana').selectOption('OTHER');
    await kasir.getByLabel('Nominal').fill('30000');
    await kasir.getByLabel('Keterangan').fill('Pengamen malam');
    await kasir.getByRole('button', { name: 'Simpan pengeluaran' }).click();
    await kasir.getByText('Menunggu persetujuan').first().waitFor();
    assert.equal(await kasir.getByRole('button', { name: 'Setujui' }).count(), 0, 'kasir tidak boleh menyetujui');
    log('pengeluaran Rp30.000 > batas menunggu persetujuan; kasir tidak punya tombol Setujui');

    await mgr.getByRole('button', { name: 'Pengeluaran', exact: true }).click();
    await mgr.getByRole('button', { name: 'Setujui' }).click();
    await mgr.getByText('Pengeluaran disetujui').waitFor();
    log('manager menyetujui');
    await mgr.getByRole('button', { name: 'Tutup', exact: true }).last().click();

    await mgr.getByRole('button', { name: 'Laporan', exact: true }).click();
    await mgr.getByText('Penjualan bersih').waitFor();
    await mgr.getByText('Rp50.000').first().waitFor(); // pengeluaran hari ini 20.000 + 30.000
    await mgr.screenshot({ path: `${shots}/exp-03-dashboard.png` });
    log('dashboard: pengeluaran hari ini Rp50.000');
    await mgr.getByRole('tab', { name: 'Pengeluaran' }).click();
    await mgr.getByRole('cell', { name: 'BBM' }).waitFor();
    await mgr.getByRole('cell', { name: 'Pengamen' }).waitFor();
    await mgr.screenshot({ path: `${shots}/exp-04-report.png` });
    log('laporan pengeluaran per kategori memuat BBM dan Pengamen');
    await mgr.getByRole('tab', { name: 'Penjualan' }).click();
    await mgr.getByText('Tidak ada data pada periode ini').waitFor();
    log('laporan penjualan kosong ditampilkan sebagai empty state');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

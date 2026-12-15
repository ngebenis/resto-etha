/* E2E karyawan & gaji (Fase 9b): API (:3000) + POS (:5173) berjalan, DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
const login = async (browser, user) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', e));
  await page.goto(POS);
  await page.getByPlaceholder('Username').fill(user); await page.getByPlaceholder('Password').fill('demo123');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await page.getByRole('button', { name: 'Keluar' }).waitFor();
  return page;
};
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const kasir = await login(browser, 'kasir');
    assert.equal(await kasir.getByRole('button', { name: 'Gaji', exact: true }).count(), 0, 'kasir tidak boleh melihat Gaji');
    log('kasir tidak melihat tombol Gaji');

    const m = await login(browser, 'manager');
    await m.getByRole('button', { name: 'Gaji', exact: true }).click();
    await m.getByRole('tab', { name: 'Karyawan' }).click();
    await m.getByText('Belum ada karyawan').waitFor();
    await m.getByLabel('Nama karyawan').fill('Budi (contoh)');
    await m.getByLabel('Jabatan').fill('Pelayan');
    await m.getByLabel('Upah harian').fill('100000');
    await m.getByLabel('Bonus Sabtu/Minggu').fill('25000');
    await m.getByRole('button', { name: 'Tambah', exact: true }).click();
    await m.getByText('Upah Rp100.000/hari · bonus Sabtu/Minggu Rp25.000/hari').waitFor();
    log('karyawan ditambahkan: upah Rp100.000/hari, bonus Sabtu/Minggu Rp25.000');
    await m.screenshot({ path: `${shots}/pay-01-employees.png` });

    await m.getByRole('tab', { name: 'Absensi' }).click();
    // Sabtu terakhir yang sudah lewat (bonus akhir pekan otomatis)
    const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7 || 7)); const sat = d.toISOString().slice(0, 10);
    await m.getByLabel('Tanggal', { exact: true }).fill(sat);
    await m.getByText('Akhir pekan — bonus Sabtu/Minggu berlaku').waitFor();
    await m.getByLabel('Bonus harian Budi (contoh)').fill('10000');
    await m.getByLabel('Catatan bonus Budi (contoh)').fill('Menggantikan teman');
    await m.getByRole('button', { name: 'Hadir', exact: true }).click();
    await m.getByText(/Hadir · Rp135\.000/).waitFor();
    await m.getByText(/bonus akhir pekan Rp25\.000/).waitFor();
    log('hadir Sabtu: 100.000 + bonus akhir pekan 25.000 + bonus harian 10.000 = Rp135.000 (tanpa lembur)');
    await m.screenshot({ path: `${shots}/pay-02-attendance.png` });

    await m.getByRole('tab', { name: 'Bonus ekstra' }).click();
    await m.getByLabel('Karyawan', { exact: true }).selectOption({ label: 'Budi (contoh)' });
    await m.getByLabel('Pekerjaan').fill('Bersihkan gudang');
    await m.getByLabel('Nominal bonus').fill('30000');
    await m.getByRole('button', { name: 'Simpan', exact: true }).click();
    await m.getByText('Budi (contoh) — Bersihkan gudang').waitFor();
    log('bonus pekerjaan ekstra Rp30.000 dicatat');

    await m.getByRole('tab', { name: 'Bayar upah' }).click();
    await m.getByText('Rp165.000').first().waitFor();
    await m.screenshot({ path: `${shots}/pay-03-due.png` });
    m.once('dialog', (x) => x.accept());
    await m.getByRole('button', { name: 'Bayar', exact: true }).click();
    await m.getByText('Tidak ada upah yang belum dibayar').waitFor();
    await m.getByText(/sumber lain/).waitFor();
    log('dibayar Rp165.000 (sumber lain); daftar belum dibayar kosong, riwayat tercatat');
    await m.getByRole('button', { name: 'Tutup', exact: true }).last().click();

    await m.getByRole('button', { name: 'Laporan', exact: true }).click();
    await m.getByRole('tab', { name: 'Gaji' }).click();
    await m.getByRole('cell', { name: 'Budi (contoh)' }).waitFor();
    await m.screenshot({ path: `${shots}/pay-04-report.png` });
    log('laporan gaji menampilkan karyawan, total dan kas keluar');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

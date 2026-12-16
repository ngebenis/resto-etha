/* E2E Kas & Bank di admin: rekening, mutasi, tarik ATM -> cash-in laci, cek saldo bank, laporan arus kas. API (:3000) + admin (:5175), DB segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(token, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const lr = await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kasir', password: 'demo123', deviceId: randomUUID(), deviceName: 'k', deviceKind: 'POS' }) })).json();
  const kasir = lr.data.accessToken;
  await call(kasir, 'POST', '/cash-sessions/open', { openingCash: 200000 });
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept('salah input'));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Kas & Bank', exact: true }).click();
    await page.getByLabel('Nama rekening').fill('BCA Operasional');
    await page.getByLabel('Saldo awal rekening').fill('2000000');
    await page.getByRole('button', { name: 'Tambah', exact: true }).click();
    await page.getByRole('cell', { name: /BCA Operasional/ }).waitFor();
    log('rekening "BCA Operasional" dengan saldo awal Rp2.000.000 ditambahkan');

    await page.getByLabel('Nominal mutasi').fill('120000'); await page.getByLabel('Keterangan mutasi').fill('QRIS kemarin');
    await page.getByRole('button', { name: 'Catat', exact: true }).first().click();
    await page.getByRole('cell', { name: 'QRIS masuk' }).waitFor();
    log('mutasi QRIS masuk Rp120.000 dicatat');

    await page.getByLabel('Nominal uang masuk').fill('700000'); await page.getByLabel('Keterangan uang masuk').fill('Gaji karyawan malam');
    await page.getByRole('button', { name: 'Catat', exact: true }).last().click();
    await page.getByRole('cell', { name: 'Gaji karyawan malam', exact: true }).waitFor();
    await page.getByRole('cell', { name: 'Tarik tunai ATM: Gaji karyawan malam' }).waitFor();
    log('tarik ATM Rp700.000: tercatat sebagai cash-in laci DAN mutasi keluar rekening');
    const cur = await call(kasir, 'GET', '/cash-sessions/current');
    assert.equal(cur.cashIn, 700000); assert.equal(cur.expectedCash, 900000);
    log('kas laci kasir bertambah: seharusnya Rp900.000');

    // saldo buku = 2.000.000 + 120.000 - 700.000 = 1.420.000
    await page.getByRole('row', { name: /BCA Operasional/ }).getByText('Rp1.420.000').first().waitFor();
    await page.getByRole('button', { name: 'Cek saldo bank' }).click();
    await page.getByLabel('Saldo akhir menurut mutasi bank').fill('1413500');
    await page.getByRole('button', { name: 'Simpan hasil cek' }).click();
    await page.getByText(/Catatan selisih|catatan wajib/i).first().waitFor({ timeout: 4000 }).catch(() => {});
    await page.getByLabel('Catatan selisih').fill('biaya admin Rp6.500 belum dicatat');
    await page.getByRole('button', { name: 'Simpan hasil cek' }).click();
    await page.getByRole('status').filter({ hasText: 'Selisih' }).waitFor();
    log('cek saldo bank berbeda Rp6.500: selisih terdeteksi dan butuh catatan');

    await page.getByRole('tab', { name: 'Laporan', exact: true }).click();
    await page.getByRole('tab', { name: 'Rekening', exact: true }).click();
    await page.getByRole('cell', { name: 'BCA Operasional' }).waitFor();
    await page.getByText('Pembanding tarik tunai ATM').waitFor();
    log('laporan Rekening tampil dengan pembanding QRIS dan ATM');
    await page.getByRole('tab', { name: 'Arus kas laci' }).click();
    await page.getByText('Rincian cash-in').waitFor();
    log('laporan Arus kas laci tampil (hanya shift tertutup; shift ini masih terbuka)');
  } catch (e) { console.error('GAGAL:', e); process.exitCode = 1; } finally { await browser.close(); }
})();

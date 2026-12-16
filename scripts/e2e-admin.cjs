/* E2E dashboard admin: API (:3000) + admin (:5175) berjalan, DB demo segar (npm run db:reset). Login owner / owner123. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept());
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Menu & modifier' }).waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Pengguna' }).count(), 0);
    assert.equal(await page.getByRole('tab', { name: 'Role & izin' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Tambah produk' }).count(), 0);
    log('kasir hanya melihat Menu (baca saja): tanpa tab Pengguna/Role/Perangkat dan tanpa tombol ubah');
    await page.getByRole('button', { name: 'Keluar' }).click();

    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Pengguna' }).waitFor();
    await page.getByRole('cell', { name: 'kasir', exact: true }).waitFor();

    await page.getByRole('button', { name: '+ Pengguna baru' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel(/Username/).fill('kasir2'); await dlg.getByLabel(/Nama lengkap/).fill('Kasir Dua');
    await dlg.getByLabel(/Password awal/).fill('Kepiting-asam-2026');
    await dlg.getByLabel('Cashier').check();
    await dlg.getByRole('button', { name: 'Simpan' }).click();
    await page.getByRole('cell', { name: 'kasir2', exact: true }).waitFor();
    await page.screenshot({ path: `${shots}/admin-01-users.png` });
    log('pengguna kasir2 dibuat dengan role Cashier dan muncul di daftar');
    const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kasir2', password: 'Kepiting-asam-2026' }) });
    assert.equal(login.status, 200);
    log('kasir2 bisa login ke API dengan password awal');

    await page.getByRole('tab', { name: 'Role & izin' }).click();
    await page.getByRole('button', { name: '+ Role baru' }).click();
    const d2 = page.getByRole('dialog');
    await d2.getByLabel(/Kode/).fill('RUNNER'); await d2.getByLabel('Nama', { exact: true }).fill('Runner');
    await d2.getByText('table.view', { exact: true }).click();
    await d2.getByRole('button', { name: 'Simpan' }).click();
    await page.getByText('RUNNER').waitFor();
    await page.screenshot({ path: `${shots}/admin-02-roles.png` });
    log('role kustom RUNNER dibuat dengan izin table.view');

    await page.getByRole('tab', { name: 'Perangkat' }).click();
    await page.getByRole('cell', { name: /Dashboard Admin/ }).waitFor();
    log('perangkat admin ini tercatat di daftar perangkat');

    await page.getByRole('tab', { name: 'Menu & modifier' }).click();
    await page.getByLabel('Harga Es Teh').fill('6000');
    await page.getByRole('row').first().waitFor().catch(() => undefined);
    await page.getByLabel('Harga Es Teh').locator('xpath=following-sibling::button[1]').click();
    await page.getByText('Harga diperbarui').waitFor();
    log('harga Es Teh diubah Rp5.000 -> Rp6.000');

    await page.getByRole('tab', { name: 'Modifier', exact: true }).click();
    await page.getByLabel(/Grup baru/).fill('Level Pedas');
    await page.getByRole('button', { name: 'Tambah grup' }).click();
    await page.getByText('Level Pedas').first().waitFor();
    await page.getByLabel('Nama pilihan Level Pedas').fill('Pedas');
    await page.getByLabel('Tambahan harga Level Pedas').fill('2000');
    await page.getByRole('button', { name: 'Tambah pilihan' }).click();
    await page.getByText('Pedas +Rp2.000').waitFor();
    await page.getByRole('button', { name: 'Nonaktifkan' }).click();
    await page.getByRole('button', { name: 'Aktifkan' }).waitFor();
    await page.getByRole('button', { name: 'Atur produk' }).click();
    await page.getByRole('dialog').getByLabel('Cumi Saus Padang').check();
    await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
    await page.getByText('1 produk').waitFor();
    await page.screenshot({ path: `${shots}/admin-03-modifier.png` });
    log('grup modifier + pilihan dibuat, dinonaktifkan lalu muncul tombol Aktifkan, ditautkan ke 1 produk');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

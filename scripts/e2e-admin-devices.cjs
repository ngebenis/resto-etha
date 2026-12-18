/* E2E kelola meja & printer di admin: API (:3000) + admin (:5175), DB demo segar. Login owner / owner123. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept());
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Meja', exact: true }).click();
    await page.locator('table').first().getByRole('cell', { name: '6T', exact: true }).waitFor();
    log('daftar 38 slot meja tampil');
    await page.getByLabel('Nomor meja').fill('99'); await page.getByLabel('Nama meja').last().fill('VIP');
    await page.getByRole('button', { name: 'Tambah meja' }).click();
    await page.getByRole('cell', { name: 'VIP' }).waitFor();
    log('meja 99 "VIP" ditambahkan');
    const row = page.locator('table').first().getByRole('row').filter({ has: page.getByRole('cell', { name: '99', exact: true }) });
    await row.getByRole('button', { name: 'Ubah' }).click();
    await row.getByLabel('Kapasitas', { exact: true }).fill('8');
    await row.getByRole('button', { name: 'Simpan' }).click();
    await page.locator('table').first().getByRole('row').filter({ has: page.getByRole('cell', { name: '99', exact: true }) }).getByRole('cell', { name: '8', exact: true }).waitFor();
    log('kapasitas meja 99 diubah menjadi 8');
    await page.getByLabel('Nama area baru').fill('Teras');
    await page.getByRole('button', { name: 'Tambah area' }).click();
    const areaRow = () => page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Teras', exact: true }) });
    await areaRow().waitFor();
    log('area "Teras" ditambahkan');
    const r18 = () => page.locator('table').first().getByRole('row').filter({ has: page.getByRole('cell', { name: '99', exact: true }) });
    await r18().getByRole('button', { name: 'Ubah' }).click();
    await r18().getByLabel('Area meja').selectOption({ label: 'Teras' });
    await r18().getByRole('button', { name: 'Simpan' }).click();
    await r18().getByRole('cell', { name: 'Teras', exact: true }).waitFor();
    log('meja 99 dipindah ke area Teras');
    await areaRow().getByRole('button', { name: 'Nonaktifkan' }).click();
    await page.waitForTimeout(800);
    assert.equal(await areaRow().getByRole('cell', { name: 'Aktif', exact: true }).count(), 1, 'area dengan meja aktif harus tetap aktif');
    log('area Teras yang masih punya meja aktif tidak bisa dinonaktifkan');
    await page.locator('table').first().getByRole('row').filter({ has: page.getByRole('cell', { name: '99', exact: true }) }).getByRole('button', { name: 'Nonaktifkan' }).click();
    await page.locator('table').first().getByRole('row').filter({ has: page.getByRole('cell', { name: '99', exact: true }) }).getByRole('button', { name: 'Aktifkan' }).waitFor();
    log('meja 99 dinonaktifkan lalu bisa diaktifkan lagi');
    await page.screenshot({ path: `${shots}/admdev-01-tables.png` });

    await page.getByRole('tab', { name: 'Printer' }).click();
    await page.getByText('Belum ada printer.').waitFor();
    await page.getByLabel('Nama baru').fill('Kasir'); await page.getByLabel('IP baru').fill('192.168.1.50');
    await page.getByRole('button', { name: 'Tambah printer' }).click();
    await page.getByText('192.168.1.50:9100').waitFor();
    log('printer struk 192.168.1.50:9100 ditambahkan');
    await page.getByRole('button', { name: 'Ubah' }).click();
    await page.getByLabel('Alamat IP').fill('192.168.1.51');
    await page.getByRole('button', { name: 'Simpan' }).click();
    await page.getByText('192.168.1.51:9100').waitFor();
    await page.getByRole('button', { name: 'Nonaktifkan' }).click();
    await page.getByText(/nonaktif/).first().waitFor();
    log('alamat printer diubah ke .51 dan printer dinonaktifkan');
    await page.screenshot({ path: `${shots}/admdev-02-printers.png` });
    // IP publik/invalid ditolak server
    await page.getByLabel('Nama baru').fill('Salah'); await page.getByLabel('IP baru').fill('bukan-ip');
    await page.getByRole('button', { name: 'Tambah printer' }).click();
    await page.getByRole('alert').or(page.getByRole('status')).filter({ hasText: /IPv4|tidak valid/i }).first().waitFor();
    log('alamat bukan IPv4 ditolak oleh server');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

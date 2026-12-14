/* E2E persediaan (Fase 8): API (:3000) + POS (:5173) berjalan, DB demo segar (npm run db:reset). */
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
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('manager');
    await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: 'Stok', exact: true }).click();
    await page.getByText('Belum ada bahan').waitFor();

    await page.getByPlaceholder('Nama bahan').fill('Udang (contoh)');
    await page.getByLabel('Satuan dasar').selectOption('g');
    await page.getByLabel('Stok minimum').fill('500');
    await page.getByRole('button', { name: 'Tambah', exact: true }).click();
    await page.getByText('Udang (contoh)').waitFor();
    log('bahan ditambahkan (satuan dasar g, minimum 500)');

    await page.getByRole('button', { name: '+ Konversi' }).click();
    await page.getByLabel('Satuan', { exact: true }).selectOption('kg');
    await page.getByLabel('Faktor').fill('1000');
    await page.getByRole('button', { name: 'Simpan konversi' }).click();
    await page.getByText('1 kg = 1.000 g').waitFor();
    log('konversi eksplisit 1 kg = 1.000 g tersimpan');

    await page.getByRole('button', { name: 'Stock opname' }).click();
    await page.getByLabel('Hitungan Udang (contoh)').fill('300');
    await page.getByRole('button', { name: /Simpan opname/ }).click();
    await page.getByText(/300 g · minimum 500/).waitFor();
    await page.getByText(/1 bahan di bawah stok minimum/).waitFor();
    log('saldo awal lewat stock opname 300 g -> peringatan stok rendah muncul');
    await page.screenshot({ path: `${shots}/inv-01-stock.png` });

    await page.getByRole('button', { name: 'Pembelian' }).click();
    await page.getByPlaceholder('Nama supplier baru').fill('Pak Haji Ikan');
    await page.getByRole('button', { name: 'Tambah supplier' }).click();
    await page.getByText('Pak Haji Ikan').first().waitFor();
    await page.getByRole('button', { name: '+ Buat PO' }).click();
    await page.getByLabel('Jumlah').fill('2');
    await page.getByLabel('Satuan', { exact: true }).selectOption('kg');
    await page.getByLabel('Harga per satuan').fill('85000');
    await page.getByRole('button', { name: 'Simpan sebagai draft' }).click();
    await page.getByText('Rp170.000').first().waitFor();
    await page.getByRole('button', { name: 'Ajukan PO' }).click();
    await page.getByText('Diajukan').first().waitFor();
    await page.getByRole('button', { name: 'Terima barang' }).click();
    await page.screenshot({ path: `${shots}/inv-02-receive.png` });
    await page.getByRole('button', { name: 'Simpan penerimaan' }).click();
    await page.getByText('Diterima', { exact: true }).first().waitFor();
    log('PO 2 kg x Rp85.000 = Rp170.000 dibuat, diajukan, diterima penuh');

    await page.getByRole('button', { name: 'Tutup' }).last().click();
    await page.getByRole('button', { name: 'Stok', exact: true }).last().click();
    await page.getByText(/2\.300 g/).waitFor();
    assert.equal(await page.getByText(/bahan di bawah stok minimum/).count(), 0);
    log('stok menjadi 2.300 g (300 + 2×1.000); peringatan hilang');

    await page.getByRole('button', { name: 'Waste' }).click();
    await page.getByLabel('Jumlah').fill('100');
    await page.getByLabel('Alasan').fill('busuk');
    await page.getByRole('button', { name: 'Simpan', exact: true }).click();
    await page.getByText(/2\.200 g/).waitFor();
    await page.getByRole('button', { name: 'Kartu stok' }).click();
    await page.getByRole('cell', { name: 'Penerimaan', exact: true }).waitFor();
    await page.getByText(/Rp85\/g/).waitFor();
    await page.getByRole('cell', { name: 'Waste', exact: true }).waitFor();
    log('waste 100 g dicatat (2.200 g); kartu stok menampilkan saldo awal, penerimaan (Rp85/g), waste');
    await page.screenshot({ path: `${shots}/inv-03-card.png` });
    console.log(`\nSEMUA ${step} LANGKAH E2E PERSEDIAAN LULUS`);
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

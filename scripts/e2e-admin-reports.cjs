/* E2E laporan di dashboard admin: API (:3000) + admin (:5175), DB demo segar. Membuat 1 order tunai Rp50.000 lewat API lalu memeriksa angka di UI. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const shots = process.argv[2] || '/tmp';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(t, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const k = (await call(null, 'POST', '/auth/login', { username: 'kasir', password: 'demo123', deviceName: 'e2e', deviceKind: 'POS' })).accessToken;
  const cat = await call(k, 'GET', '/menu/catalog');
  const cumi = cat.products.find((p) => p.name === 'Cumi Saus Padang'); const teh = cat.products.find((p) => p.name === 'Es Teh');
  const tables = await call(k, 'GET', '/tables');
  const orderId = crypto.randomUUID();
  await call(k, 'POST', '/orders', { id: orderId, tableId: tables[4].id });
  await call(k, 'POST', `/orders/${orderId}/items`, { items: [{ id: crypto.randomUUID(), productId: cumi.id, quantity: 1 }, { id: crypto.randomUUID(), productId: teh.id, quantity: 1 }] });
  await call(k, 'POST', `/orders/${orderId}/send`);
  await call(k, 'POST', `/orders/${orderId}/checkout`);
  await call(k, 'POST', '/cash-sessions/open', { openingCash: 100000 });
  await call(k, 'POST', '/payments', { id: crypto.randomUUID(), orderId, method: 'CASH', tenderedAmount: 50000 });
  log('data: order Cumi + Es Teh = Rp50.000 dibayar tunai');

  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(ADMIN);
    await page.getByPlaceholder('Username').fill('owner'); await page.getByPlaceholder('Password').fill('owner123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('tab', { name: 'Laporan' }).click();
    await page.getByText('Penjualan bersih').waitFor();
    await page.getByText('Rp50.000').first().waitFor();
    await page.screenshot({ path: `${shots}/adminrep-01-dashboard.png` });
    log('ringkasan: penjualan bersih Rp50.000');
    await page.getByRole('tab', { name: 'Penjualan', exact: true }).click();
    await page.getByRole('cell', { name: 'Total' }).waitFor();
    await page.getByRole('cell', { name: 'Rp50.000' }).first().waitFor();
    log('laporan penjualan: total Rp50.000');
    {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Unduh PDF' }).click()]);
      assert.match(dl.suggestedFilename(), /^laporan-sales-.*\.pdf$/);
      const file = `${shots}/laporan-penjualan.pdf`; await dl.saveAs(file);
      const fs = require('node:fs'); assert.equal(fs.readFileSync(file).subarray(0, 5).toString(), '%PDF-');
      const txt = require('node:child_process').spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
      if (!txt.error) { assert.match(txt.stdout, /Laporan Penjualan/); assert.match(txt.stdout, /Rp50\.000/); }
      log('Unduh PDF penjualan: berkas PDF valid' + (txt.error ? '' : ', memuat judul dan total Rp50.000'));
      const [dx] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Unduh Excel' }).click()]);
      assert.match(dx.suggestedFilename(), /^laporan-sales-.*\.xlsx$/);
      const xf = `${shots}/laporan-penjualan.xlsx`; await dx.saveAs(xf);
      assert.equal(require('node:fs').readFileSync(xf).subarray(0, 2).toString(), 'PK');
      log('Unduh Excel penjualan: berkas xlsx valid (zip)');
    }
    await page.getByRole('tab', { name: 'Produk', exact: true }).click();
    await page.getByRole('cell', { name: 'Cumi Saus Padang' }).waitFor();
    await page.getByRole('tab', { name: 'Pembayaran' }).click();
    await page.getByRole('cell', { name: 'Tunai' }).waitFor();
    await page.getByText(/selisih/).waitFor();
    log('produk & pembayaran (Tunai) tampil, rekonsiliasi ada');
    await page.getByRole('tab', { name: 'Stok' }).click();
    await page.getByText('Posisi stok saat ini').waitFor();
    await page.getByRole('tab', { name: 'Pembelian' }).click();
    await page.getByRole('tab', { name: 'Gaji' }).click();
    await page.screenshot({ path: `${shots}/adminrep-02-payroll.png` });
    log('tab stok, pembelian, gaji terbuka tanpa error');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

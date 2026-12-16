/* E2E printer Bluetooth: browser disimulasikan sebagai aplikasi native; plugin BtPrinter DITIRUKAN (window.Capacitor.nativePromise).
 * Menguji alur UI + antrean server + agen cetak di bundel web yang sama dengan APK, BUKAN Bluetooth/printer asli.
 * Butuh API (:3000) + POS vite (:5173), DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const POS = process.env.POS_URL || 'http://localhost:5173';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const shots = process.argv[2] || '/tmp';
async function call(token, method, path, body, dev) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(dev ? { 'x-device-id': dev } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
const until = async (fn, ms = 20000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout menunggu kondisi'); await new Promise((r) => setTimeout(r, 200)); } };
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.addInitScript(() => {
      localStorage.setItem('resto.serverUrl', 'http://localhost:3000');
      window.androidBridge = { postMessage() {} };
      window.__btPrints = []; window.__btFail = false;
      window.Capacitor = {
        PluginHeaders: [{ name: 'BtPrinter', methods: ['status', 'requestAccess', 'listPaired', 'print'].map((name) => ({ name, rtype: 'promise' })) }],
        nativePromise: async (plugin, method, opts) => {
          if (plugin !== 'BtPrinter') throw new Error('plugin tak dikenal ' + plugin);
          if (method === 'status') return { supported: true, enabled: true, permissionGranted: true };
          if (method === 'requestAccess') return { granted: true };
          if (method === 'listPaired') return { devices: [{ name: 'Putian BT-80', address: 'AA:BB:CC:DD:EE:FF' }] };
          if (method === 'print') {
            if (window.__btFail) throw new Error('Tidak bisa terhubung ke printer (tiruan)');
            window.__btPrints.push({ address: opts.address, text: atob(opts.dataBase64) }); return { bytes: opts.dataBase64.length };
          }
          throw new Error('metode tak dikenal ' + method);
        },
      };
    });
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('manager'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();
    await page.getByText('Printer Bluetooth (tablet ini)').waitFor();
    await page.getByRole('button', { name: /Cari printer yang sudah dipasangkan/ }).click();
    await page.getByLabel('Printer Bluetooth', { exact: true }).waitFor();
    await page.screenshot({ path: `${shots}/bt-01-pilih.png` });
    await page.getByRole('button', { name: 'Daftarkan di tablet ini' }).click();
    await page.getByText(/Bluetooth · tablet/).waitFor();
    log('manager mencari printer terpasang, mendaftarkannya; muncul di daftar sebagai "Bluetooth · tablet …"');

    await page.getByRole('button', { name: 'Kolom', exact: true }).click();
    await page.getByLabel('Jumlah kolom').fill('31');
    await page.getByRole('button', { name: 'Simpan', exact: true }).click();
    await page.getByText(/31 kolom \(manual\)/).waitFor();
    log('jumlah kolom printer diatur manual 31 (dari POS) dan tampil di daftar');
    await page.getByRole('button', { name: 'Tes langsung' }).click();
    await until(() => page.evaluate(() => window.__btPrints.length === 1));
    const direct = await page.evaluate(() => window.__btPrints[0]);
    assert.equal(direct.address, 'AA:BB:CC:DD:EE:FF');
    assert.ok(direct.text.includes('1234567890'.repeat(4).slice(0, 31)) && !direct.text.includes('1234567890'.repeat(4).slice(0, 32)), 'penggaris tes harus tepat 31 karakter');
    await page.screenshot({ path: `${shots}/bt-02-terdaftar.png` });
    log('tes langsung mengirim byte ESC/POS ke alamat printer yang dipilih');

    // Tablet kasir LAIN membayar order -> struk harus keluar di printer tablet ini
    const kasir = (await call(null, 'POST', '/auth/login', { username: 'kasir', password: 'demo123', deviceId: randomUUID(), deviceName: 'Kasir-2', deviceKind: 'POS' })).accessToken;
    const cat = await call(kasir, 'GET', '/menu/catalog');
    const tables = await call(kasir, 'GET', '/tables');
    const orderId = randomUUID();
    await call(kasir, 'POST', '/orders', { id: orderId, tableId: tables.find((t) => t.tableNumber === 9).id });
    await call(kasir, 'POST', `/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: cat.products.find((p) => p.name === 'Nasi Putih').id, quantity: 2 }] });
    await call(kasir, 'POST', `/orders/${orderId}/send`);
    const total = (await call(kasir, 'POST', `/orders/${orderId}/checkout`)).total;
    if (!(await call(kasir, 'GET', '/cash-sessions/current'))) await call(kasir, 'POST', '/cash-sessions/open', { openingCash: 0 });
    await call(kasir, 'POST', '/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: total });
    await until(() => page.evaluate(() => window.__btPrints.some((p) => /Nasi Putih/.test(p.text))), 25000);
    const jobs = await call(kasir, 'GET', `/print-jobs?orderId=${orderId}`);
    assert.equal(jobs[0].status, 'SENT');
    log('pembayaran dari tablet lain: struk tercetak di printer tablet ini, status pekerjaan SENT di server');

    // Gagal cetak -> tercatat, lalu berhasil setelah printer kembali
    await page.evaluate(() => { window.__btFail = true; });
    const before = await page.evaluate(() => window.__btPrints.length);
    await call(kasir, 'POST', '/print-jobs/receipt', { orderId, reason: 'uji gagal cetak' });
    const failed = await until(async () => (await call(kasir, 'GET', `/print-jobs?orderId=${orderId}`)).find((j) => j.isReprint && j.lastError), 20000);
    assert.match(failed.lastError, /tidak bisa terhubung/i);
    assert.equal(await page.evaluate(() => window.__btPrints.length), before);
    log('printer terputus: pekerjaan tidak hilang, galat tercatat di server');
    await page.evaluate(() => { window.__btFail = false; });
    await until(async () => (await call(kasir, 'GET', `/print-jobs?orderId=${orderId}`)).find((j) => j.isReprint)?.status === 'SENT', 30000);
    const copy = await page.evaluate(() => window.__btPrints[window.__btPrints.length - 1].text);
    assert.match(copy, /SALINAN/);
    assert.equal((await call(kasir, 'GET', `/orders/${orderId}`)).status, 'PAID');
    log('printer tersambung kembali: salinan struk tercetak otomatis; order tetap PAID');

    await page.screenshot({ path: `${shots}/bt-03-selesai.png` });
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Lepas' }).click();
    await page.getByRole('button', { name: /Cari printer yang sudah dipasangkan/ }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('resto.btPrinter')), null);
    const mgr = (await call(null, 'POST', '/auth/login', { username: 'manager', password: 'demo123', deviceId: randomUUID(), deviceName: 'm', deviceKind: 'ADMIN' })).accessToken;
    const printers = await call(mgr, 'GET', '/printers');
    assert.equal(printers.find((p) => p.transport === 'BLUETOOTH').isActive, false);
    log('"Lepas": konfigurasi lokal dihapus dan printer dinonaktifkan di server (struk berikutnya tidak lagi menunggu tablet ini)');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

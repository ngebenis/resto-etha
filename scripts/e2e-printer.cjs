/* E2E printer (Fase 7): butuh API (:3000, worker cetak aktif), POS (:5173) dan DB demo segar (npm run db:reset).
 * Printer ESC/POS ditiru dengan server TCP lokal yang menampung byte. Jalankan: node scripts/e2e-printer.cjs [dir-screenshot] */
const { chromium } = require('playwright');
const net = require('node:net');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';

class Fake {
  constructor() { this.buf = []; }
  async start(port = 0) {
    this.server = net.createServer((s) => s.on('data', (d) => this.buf.push(d)));
    await new Promise((r) => this.server.listen(port, '127.0.0.1', r));
    this.port = this.server.address().port; return this;
  }
  stop() { return new Promise((r) => this.server.close(r)); }
  text() { return Buffer.concat(this.buf).toString('latin1'); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t > ms) throw new Error('timeout'); await sleep(200); } }
async function apiLogin(u) {
  const r = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo123', deviceName: 'e2e', deviceKind: 'POS' }) })).json();
  assert.ok(r.success, JSON.stringify(r)); return r.data.accessToken;
}
const call = async (tok, m, p, body) => (await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: body ? JSON.stringify(body) : undefined })).json();

async function paidOrder(tok, tableNo) {
  const cat = (await call(tok, 'GET', '/menu/catalog')).data;
  const lay = (await call(tok, 'GET', '/tables/layout')).data;
  const id = crypto.randomUUID();
  await call(tok, 'POST', '/orders', { id, tableId: lay.tables.find((t) => t.tableNumber === tableNo).id });
  await call(tok, 'POST', `/orders/${id}/items`, { items: [{ id: crypto.randomUUID(), productId: cat.products.find((p) => p.name === 'Udang Rebus').id, quantity: 1 }] });
  await call(tok, 'POST', `/orders/${id}/send`);
  const total = (await call(tok, 'POST', `/orders/${id}/checkout`)).data.total;
  const pay = await call(tok, 'POST', '/payments', { id: crypto.randomUUID(), orderId: id, method: 'CASH', tenderedAmount: total });
  assert.ok(pay.success, JSON.stringify(pay));
  return { id, total };
}

(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const fake = await new Fake().start();
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('manager');
    await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: 'Printer', exact: true }).click();

    await page.getByPlaceholder('Nama (mis. Kasir)').fill('Kasir');
    await page.getByPlaceholder(/IP/).fill('8.8.8.8');
    await page.getByLabel('Port').fill(String(fake.port));
    await page.getByRole('button', { name: 'Tambah printer' }).click();
    await page.getByText(/Host printer harus alamat IPv4 jaringan lokal/).waitFor();
    log('IP publik (8.8.8.8) ditolak server dengan pesan jelas');
    await page.getByPlaceholder(/IP/).fill('127.0.0.1'); // form tetap terisi setelah galat
    await page.getByRole('button', { name: 'Tambah printer' }).click();
    await page.getByText('127.0.0.1:' + fake.port).waitFor();
    log('printer struk ditambahkan lewat UI');

    await page.getByRole('button', { name: 'Cetak tes' }).click();
    await until(() => fake.text().includes('TES CETAK'));
    await page.getByText('Terkirim ke printer').first().waitFor();
    log('cetak tes: byte ESC/POS diterima printer tiruan; UI menampilkan "Terkirim ke printer"');
    await page.screenshot({ path: `${shots}/prn-01-printers.png` });
    await page.getByRole('button', { name: 'Tutup' }).click();

    // pembayaran -> struk otomatis
    const kas = await apiLogin('kasir');
    await call(kas, 'POST', '/cash-sessions/open', { openingCash: 0 });
    await paidOrder(kas, 2);
    await until(() => /TOTAL\s+Rp55\.000/.test(fake.text()));
    assert.ok(fake.text().includes('Santiga Seafood Abeng'));
    log('pembayaran tunai Rp55.000 -> struk otomatis tercetak (TOTAL Rp55.000)');

    // cetak ulang dari UI
    await page.getByRole('button', { name: 'Riwayat' }).click();
    await page.getByRole('button', { name: /Rp55\.000/ }).first().click();
    await page.getByText('Struk: Terkirim ke printer').waitFor();
    await page.getByRole('button', { name: /Cetak ulang struk/ }).click();
    await page.getByRole('textbox').fill('pelanggan minta salinan');
    await page.getByRole('button', { name: 'Cetak ulang', exact: true }).click();
    await until(() => fake.text().includes('SALINAN #1'));
    log('cetak ulang lewat UI (dengan alasan): struk bertanda SALINAN #1 tercetak');
    await page.screenshot({ path: `${shots}/prn-02-order-printed.png` });

    // printer mati
    const port = fake.port; await fake.stop();
    const o2 = await paidOrder(kas, 3);
    const st = (await call(kas, 'GET', '/orders/' + o2.id)).data.status;
    assert.equal(st, 'PAID');
    await page.getByRole('button', { name: '← Denah' }).first().click();
    await page.getByRole('button', { name: 'Riwayat' }).click();
    await page.getByRole('button', { name: /Rp55\.000/ }).first().click();
    await page.getByText(/Struk: Menunggu/).waitFor({ timeout: 15000 });
    log('printer mati: pembayaran tetap PAID; UI menunjukkan struk "Menunggu / mencoba lagi" + galat');
    await page.screenshot({ path: `${shots}/prn-03-printer-down.png` });

    // printer hidup lagi di port yang sama -> worker mencoba ulang otomatis (backoff)
    const fake2 = await new Fake().start(port);
    await until(() => /TOTAL\s+Rp55\.000/.test(fake2.text()), 30000);
    log('printer pulih: worker mengirim ulang otomatis dan struk tercetak tanpa intervensi');
    await fake2.stop();
    console.log(`\nSEMUA ${step} LANGKAH E2E PRINTER LULUS`);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

/* E2E resep + porsi siap saji: API (:3000), POS (:5173), admin (:5175), DB demo segar. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
const ADMIN = process.env.ADMIN_URL || 'http://localhost:5175';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function call(t, method, path, body) {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.ok(j.success, `${method} ${path}: ${JSON.stringify(j)}`); return j.data;
}
const login = async (u, p) => (await call(null, 'POST', '/auth/login', { username: u, password: p, deviceName: 'e2e', deviceKind: 'POS' })).accessToken;
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const owner = await login('owner', 'owner123'); const dapur = await login('dapur', 'demo123');
  const ing = await call(owner, 'POST', '/inventory/ingredients', { name: 'Cumi (e2e)', baseUnit: 'g' });
  await call(owner, 'POST', '/inventory/opname', { id: crypto.randomUUID(), note: 'saldo awal e2e', lines: [{ ingredientId: ing.id, countedQuantity: 1000 }] });
  const stock = async () => (await call(owner, 'GET', '/inventory/ingredients')).find((i) => i.id === ing.id).quantity;

  const browser = await chromium.launch();
  try {
    const admin = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    admin.on('pageerror', (e) => console.error('PAGEERROR', e)); admin.on('dialog', (d) => d.accept());
    await admin.goto(ADMIN);
    await admin.getByPlaceholder('Username').fill('owner'); await admin.getByPlaceholder('Password').fill('owner123');
    await admin.getByRole('button', { name: 'Masuk', exact: true }).click();
    await admin.getByRole('tab', { name: 'Resep' }).click();
    await admin.getByText('30 menit').waitFor();
    log('pengaturan lama porsi matang ditahan: default 30 menit');
    await admin.getByLabel('Menit ditahan').fill('45');
    await admin.getByRole('button', { name: 'Simpan', exact: true }).click();
    await admin.getByText('45 menit').waitFor();
    log('batas waktu diubah di pengaturan menjadi 45 menit');
    const row = admin.getByRole('row').filter({ hasText: 'Cumi Saus Padang' });
    await row.getByRole('button', { name: 'Buat resep' }).click();
    await admin.getByLabel('Bahan').selectOption({ label: 'Cumi (e2e)' });
    await admin.getByLabel('Jumlah').fill('200');
    await admin.getByRole('button', { name: 'Simpan draf' }).click();
    await admin.getByText('Draf (belum memotong stok)').waitFor();
    await admin.getByRole('row').filter({ hasText: 'Cumi Saus Padang' }).getByRole('button', { name: 'Konfirmasi' }).click();
    await admin.getByText('Terkonfirmasi (memotong stok)').waitFor();
    await admin.screenshot({ path: `${shots}/recipe-01-admin.png` });
    log('resep Cumi Saus Padang: 200 g Cumi, disimpan draf lalu dikonfirmasi');

    const pos = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    pos.on('pageerror', (e) => console.error('PAGEERROR', e));
    await pos.goto(POS);
    await pos.getByPlaceholder('Username').fill('kasir'); await pos.getByPlaceholder('Password').fill('demo123');
    await pos.getByRole('button', { name: 'Masuk', exact: true }).click();
    await pos.getByRole('button', { name: /^Meja 1 Kosong/ }).click();
    await pos.getByText('Pilih menu').waitFor();
    await pos.getByRole('button', { name: /Cumi Saus Padang/ }).first().click();
    await pos.getByRole('button', { name: /Kirim ke dapur/ }).click();
    await pos.getByText(/Terkirim ke dapur/).waitFor();
    assert.equal(await stock(), 800);
    log('kirim ke dapur: stok Cumi 1000 → 800 g');

    // dapur menandai matang, manager membatalkan (customer batal)
    const mgr = await login('manager', 'demo123');
    const tickets = await call(dapur, 'GET', '/kitchen/tickets');
    const kid = tickets[0].items[0].id;
    await call(dapur, 'PATCH', `/kitchen/items/${kid}/status`, { status: 'PREPARING' });
    await call(dapur, 'PATCH', `/kitchen/items/${kid}/status`, { status: 'READY' });
    const order1 = (await call(mgr, 'GET', '/tables')).find((t) => t.tableNumber === 1).activeOrderId;
    const o1 = await call(mgr, 'GET', `/orders/${order1}`);
    await call(mgr, 'POST', `/orders/${order1}/items/${o1.items[0].id}/cancel`, { reason: 'Customer batal' });
    assert.equal(await stock(), 800);
    log('item matang dibatalkan: stok tetap 800 g, porsi siap saji tercatat');

    await pos.getByRole('button', { name: /← Denah/ }).click();
    await pos.getByRole('button', { name: /^Meja 2A Kosong/ }).click();
    await pos.getByText('Pilih menu').waitFor();
    await pos.getByRole('button', { name: /Cumi Saus Padang/ }).first().click();
    await pos.getByRole('button', { name: /Kirim ke dapur/ }).click();
    await pos.getByText('Ada porsi siap saji').waitFor();
    await pos.screenshot({ path: `${shots}/recipe-02-offer.png` });
    log('pesanan baru untuk menu yang sama: POS menawarkan porsi siap saji');
    await pos.getByRole('dialog').or(pos.locator('.card').filter({ hasText: 'Ada porsi siap saji' })).getByRole('button', { name: 'Kirim ke dapur' }).click();
    await pos.getByText(/Terkirim ke dapur/).waitFor();
    assert.equal(await stock(), 800);
    log('memakai porsi siap saji: stok tetap 800 g (tidak dipotong lagi)');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL:', e); process.exit(1); });

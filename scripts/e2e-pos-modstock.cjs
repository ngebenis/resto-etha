/* E2E stok modifier lewat layar POS. API (:3000) + POS (:5173), DB segar.
 * Resep dasar 200 g cumi/porsi, modifier "Tambah cumi" +100 g; fitur dinonaktifkan lalu diaktifkan. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const POS = process.env.POS_URL || 'http://localhost:5173';
const call = async (t, m, p, b) => { const j = await (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json(); assert.ok(j.success, `${m} ${p}: ${JSON.stringify(j)}`); return j.data; };
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const t = (await call(null, 'POST', '/auth/login', { username: 'owner', password: 'owner123', deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'ADMIN' })).accessToken;
  const ing = await call(t, 'POST', '/inventory/ingredients', { name: 'Cumi e2e POS', baseUnit: 'g' });
  await call(t, 'POST', '/inventory/opname', { id: crypto.randomUUID(), note: 'awal', lines: [{ ingredientId: ing.id, countedQuantity: 5000 }] });
  const pid = (await call(t, 'GET', '/menu/catalog')).products.find((p) => p.name === 'Cumi Saus Padang').id;
  await call(t, 'PUT', `/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 200 }] });
  await call(t, 'POST', `/recipes/${pid}/confirm`);
  const g = await call(t, 'POST', '/menu/modifier-groups', { name: 'Porsi', minSelect: 0, maxSelect: 2 });
  const grp = await call(t, 'POST', `/menu/modifier-groups/${g.id}/modifiers`, { name: 'Tambah cumi', priceDelta: 15000 });
  const mod = grp.modifiers.find((m) => m.name === 'Tambah cumi');
  await call(t, 'PUT', `/menu/products/${pid}/modifier-groups`, { groupIds: [g.id] });
  await call(t, 'PUT', `/recipes/modifier-stock/${mod.id}`, { items: [{ ingredientId: ing.id, effect: 'ADD', quantity: 100 }] });
  const raw = (await call(t, 'GET', '/inventory/ingredients')).find((i) => i.id === ing.id);
  const key = ['onHand', 'quantity', 'stock', 'balance'].find((k) => raw[k] !== undefined);
  assert.ok(key, `kolom stok tidak ditemukan: ${JSON.stringify(raw)}`);
  const bal = async () => Number((await call(t, 'GET', '/inventory/ingredients')).find((i) => i.id === ing.id)[key]);
  assert.equal(await bal(), 5000);

  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill('kasir'); await page.getByPlaceholder('Password').fill('demo123');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    const order = async (table) => {
      await page.getByRole('button', { name: new RegExp(`^Meja ${table} Kosong`) }).click();
      await page.getByText('Pilih menu').waitFor();
      await page.getByRole('button', { name: /Cumi Saus Padang/ }).first().click();
      await page.getByRole('checkbox', { name: /Tambah cumi/ }).click();
      await page.getByRole('button', { name: /^Tambah ·/ }).click();
      await page.getByText('+ Tambah cumi').waitFor();
      await page.getByRole('button', { name: /Kirim ke dapur/ }).click();
      await page.getByText(/Terkirim ke dapur/).waitFor();
      await page.getByRole('button', { name: '← Denah' }).click();
    };
    await order(1);
    assert.equal(await bal(), 4800);
    log('fitur NONAKTIF: pesanan + "Tambah cumi" dari POS memotong 200 g (resep dasar saja): stok 5000 → 4800');
    await call(t, 'PUT', '/recipes/modifier-stock/enabled', { enabled: true });
    await order(2);
    assert.equal(await bal(), 4800 - 300);
    log('fitur AKTIF: pesanan yang sama memotong 300 g (200 + 100 modifier): stok 4800 → 4500');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

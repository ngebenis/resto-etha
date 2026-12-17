/* E2E layar POS: (1) refund dengan pilihan nasib bahan menurut status dapur, QRIS wajib referensi;
 * (2) antrean persetujuan cash-in di atas batas (kasir tidak bisa menyetujui; manager setujui/tolak).
 * API (:3000) + POS (:5173), DB segar. Data disiapkan via API. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
const POS = process.env.POS_URL || 'http://localhost:5173';
const call = async (t, m, p, b) => (await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined })).json();
const ok = (r) => { assert.ok(r.success, JSON.stringify(r)); return r.data; };
const login = async (u, p) => ok(await call(null, 'POST', '/auth/login', { username: u, password: p, deviceId: crypto.randomUUID(), deviceName: 'e2e', deviceKind: 'POS' })).accessToken;
const find = (o, id) => { if (!o || typeof o !== 'object') return null; if (o.orderItemId === id) return o; for (const v of Object.values(o)) { const r = find(v, id); if (r) return r; } return null; };

(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  const mgr = await login('manager', 'demo123'); const kasir = await login('kasir', 'demo123'); const dapur = await login('dapur', 'demo123');
  const cat = ok(await call(kasir, 'GET', '/menu/catalog'));
  const prod = (n) => cat.products.find((p) => p.name === n).id;
  const tables = ok(await call(kasir, 'GET', '/tables'));
  const ing = ok(await call(mgr, 'POST', '/inventory/ingredients', { name: 'Cumi e2e refund', baseUnit: 'g' }));
  ok(await call(mgr, 'POST', '/inventory/opname', { id: crypto.randomUUID(), note: 'awal', lines: [{ ingredientId: ing.id, countedQuantity: 5000 }] }));
  const cumi = prod('Cumi Saus Padang');
  ok(await call(mgr, 'PUT', `/recipes/${cumi}`, { items: [{ ingredientId: ing.id, quantity: 200 }] }));
  ok(await call(mgr, 'POST', `/recipes/${cumi}/confirm`));
  const stockKey = Object.keys(ok(await call(mgr, 'GET', '/inventory/ingredients')).find((i) => i.id === ing.id)).find((k) => ['onHand', 'quantity', 'stock', 'balance'].includes(k));
  const bal = async () => Number(ok(await call(mgr, 'GET', '/inventory/ingredients')).find((i) => i.id === ing.id)[stockKey]);
  ok(await call(kasir, 'POST', '/cash-sessions/open', { openingCash: 0 }));
  ok(await call(mgr, 'POST', '/cash-sessions/open', { openingCash: 2000000 }));

  async function paid(tableIdx, productId, qty, method = 'CASH', kitchen = []) {
    const orderId = crypto.randomUUID(); const itemId = crypto.randomUUID();
    ok(await call(kasir, 'POST', '/orders', { id: orderId, tableId: tables[tableIdx].id }));
    ok(await call(kasir, 'POST', `/orders/${orderId}/items`, { items: [{ id: itemId, productId, quantity: qty }] }));
    ok(await call(kasir, 'POST', `/orders/${orderId}/send`));
    if (kitchen.length) {
      const it = find(ok(await call(dapur, 'GET', '/kitchen/tickets')), itemId);
      for (const st of kitchen) ok(await call(dapur, 'PATCH', `/kitchen/items/${it.id}/status`, { status: st }));
    }
    const total = ok(await call(kasir, 'POST', `/orders/${orderId}/checkout`)).total;
    if (method === 'CASH') ok(await call(kasir, 'POST', '/payments', { id: crypto.randomUUID(), orderId, method, tenderedAmount: total }));
    else { const pid = crypto.randomUUID(); ok(await call(kasir, 'POST', '/payments', { id: pid, orderId, method })); ok(await call(kasir, 'POST', `/payments/${pid}/verify`, { reference: 'QRIS-REF-001' })); }
    return ok(await call(kasir, 'GET', `/orders/${orderId}`)).orderNo;
  }
  const A = await paid(0, cumi, 2);                                   // belum dimasak (NEW)
  const B = await paid(1, cumi, 1, 'CASH', ['PREPARING', 'READY', 'SERVED']); // sudah disajikan
  const C = await paid(2, prod('Nasi Putih'), 1, 'QRIS_STATIC');
  assert.equal(await bal(), 5000 - 600);

  const bank = ok(await call(mgr, 'POST', '/bank/accounts', { name: 'BCA e2e', openingBalance: 5000000, openingDate: new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10) }));
  void bank;
  ok(await call(mgr, 'POST', '/cash/settings', { limit: 500000 }));

  const browser = await chromium.launch();
  const openPage = async (user, pw = 'demo123') => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true })).newPage();
    page.on('pageerror', (e) => console.error('PAGEERROR', e));
    page.on('dialog', (d) => d.accept());
    await page.goto(POS);
    await page.getByPlaceholder('Username').fill(user); await page.getByPlaceholder('Password').fill(pw);
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await page.getByRole('button', { name: 'Keluar' }).waitFor();
    return page;
  };
  const openRefund = async (page, orderNo) => {
    await page.getByRole('button', { name: 'Riwayat' }).click();
    await page.getByText(`#${orderNo}`).first().click();
    await page.getByRole('button', { name: /Refund \/ koreksi/ }).click();
  };
  try {
    // ===== Refund =====
    const m = await openPage('manager');
    await openRefund(m, A);
    const procBtn = m.getByRole('button', { name: 'Proses refund' });
    assert.ok(await procBtn.isDisabled());
    await m.getByRole('button', { name: '+', exact: true }).first().click();
    assert.ok(await procBtn.isDisabled(), 'alasan wajib');
    const opts = await m.getByLabel('Nasib bahan Cumi Saus Padang').locator('option').allTextContents();
    assert.deepEqual(opts, ['Kembalikan ke stok', 'Terbuang']);
    log('item belum dimasak: pilihan Kembalikan ke stok / Terbuang; tombol proses nonaktif sebelum alasan diisi');
    await m.getByPlaceholder('Alasan refund (wajib)').fill('Salah pesan');
    await procBtn.click();
    await m.getByText(/Refund .* tercatat/).waitFor();
    assert.equal(await bal(), 5000 - 600 + 200);
    log('refund 1 dari 2 porsi dengan bawaan "Kembalikan ke stok": stok bertambah 200 g (5000 → 4600)');

    await m.getByRole('button', { name: '← Denah' }).click().catch(() => {});
    await openRefund(m, B).catch(async () => { await m.reload(); await m.getByRole('button', { name: 'Keluar' }).waitFor(); await openRefund(m, B); });
    await m.getByRole('button', { name: '+', exact: true }).first().click();
    const optsB = await m.getByLabel('Nasib bahan Cumi Saus Padang').locator('option').allTextContents();
    assert.deepEqual(optsB, ['Terbuang']);
    await m.getByPlaceholder('Alasan refund (wajib)').fill('Pelanggan komplain');
    await m.getByRole('button', { name: 'Proses refund' }).click();
    await m.getByText(/Refund .* tercatat/).waitFor();
    assert.equal(await bal(), 4600);
    log('item sudah disajikan: hanya pilihan Terbuang; stok tidak berubah (4600)');

    await m.reload(); await m.getByRole('button', { name: 'Keluar' }).waitFor();
    await openRefund(m, C);
    await m.getByRole('button', { name: '+', exact: true }).first().click();
    await m.getByPlaceholder('Alasan refund (wajib)').fill('Salah menu');
    assert.ok(await m.getByRole('button', { name: 'Proses refund' }).isDisabled());
    await m.getByPlaceholder(/Referensi bukti transfer/).fill('REF-BALIK-9');
    await m.getByRole('button', { name: 'Proses refund' }).click();
    await m.getByText(/Refund .* tercatat/).waitFor();
    log('refund QRIS: tombol nonaktif sampai referensi bukti pengembalian diisi, lalu tercatat');

    // ===== Persetujuan cash-in =====
    const k = await openPage('kasir');
    const cashIn = async (page, amount, desc) => {
      if (!(await page.getByLabel('Rekening ditarik').isVisible())) await page.getByRole('button', { name: 'Cash-in', exact: true }).click();
      await page.getByLabel('Rekening ditarik').selectOption({ label: 'BCA e2e' });
      await page.getByLabel('Nilai cash-in (Rp)').fill(String(amount));
      await page.getByLabel('Keterangan cash-in').fill(desc);
      await page.getByRole('button', { name: 'Simpan cash-in' }).click();
    };
    await cashIn(k, 1000000, 'Tarik ATM besar');
    await k.getByText('Nominal di atas batas: menunggu persetujuan').waitFor();
    await k.getByText('Menunggu persetujuan (belum memengaruhi kas)').waitFor();
    assert.equal(await k.getByRole('button', { name: 'Setujui', exact: true }).count(), 0);
    const acc = () => call(mgr, 'GET', '/bank/accounts').then((r) => ok(r).find((a) => a.name === 'BCA e2e').bookBalance);
    assert.equal(await acc(), 5000000);
    log('kasir: cash-in Rp1.000.000 > batas Rp500.000 masuk antrean; tidak ada tombol Setujui; saldo rekening belum berubah');

    const mg2 = await openPage('manager');
    await mg2.getByRole('button', { name: 'Cash-in', exact: true }).click();
    await mg2.getByText('Tarik ATM besar').waitFor();
    await mg2.getByRole('button', { name: 'Setujui', exact: true }).click();
    await mg2.getByText('Permintaan disetujui').waitFor();
    assert.equal(await acc(), 4000000);
    log('manager menyetujui: saldo rekening berkurang menjadi Rp4.000.000');

    await cashIn(k, 700000, 'Tarik kedua');
    await k.getByText('Nominal di atas batas: menunggu persetujuan').waitFor();
    await mg2.reload(); await mg2.getByRole('button', { name: 'Keluar' }).waitFor();
    await mg2.getByRole('button', { name: 'Cash-in', exact: true }).click();
    await mg2.getByText('Tarik kedua').waitFor();
    await mg2.getByRole('button', { name: 'Tolak', exact: true }).click();
    await mg2.getByRole('textbox').last().fill('Tidak sesuai kebutuhan');
    await mg2.getByRole('button', { name: 'Tolak', exact: true }).last().click();
    await mg2.getByText('Permintaan ditolak').waitFor();
    assert.equal(await acc(), 4000000);
    log('manager menolak permintaan kedua dengan alasan; saldo rekening tetap Rp4.000.000');
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

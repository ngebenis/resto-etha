/* E2E cash-in laci di POS: API (:3000) + POS (:5173), DB demo segar (npm run db:reset). */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const POS = process.env.POS_URL || 'http://localhost:5173';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';
async function login(browser, user) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', e));
  await page.goto(POS);
  await page.getByPlaceholder('Username').fill(user);
  await page.getByPlaceholder('Password').fill('demo123');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await page.getByRole('button', { name: 'Keluar' }).waitFor();
  return page;
}
(async () => {
  let step = 0; const log = (m) => console.log(`✓ ${++step}. ${m}`);
  // siapkan rekening lewat API sebagai manager
  const lg = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'manager', password: 'demo123', deviceId: '11111111-1111-4111-8111-111111111111', deviceName: 'e2e', deviceKind: 'ADMIN' }) })).json();
  const tok = lg.data.accessToken;
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const r = await fetch(`${API}/bank/accounts`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ name: 'BCA Operasional', openingBalance: 5000000, openingDate: today }) });
  assert.ok(r.ok);
  const browser = await chromium.launch();
  try {
    const kasir = await login(browser, 'kasir');
    assert.equal(await kasir.getByRole('button', { name: 'Cash-in', exact: true }).count(), 0, 'tanpa shift tidak ada tombol');
    await kasir.getByRole('button', { name: '○ Buka shift' }).click();
    await kasir.getByRole('textbox', { name: /Saldo kas awal/ }).fill('100000');
    await kasir.getByRole('button', { name: 'Buka shift', exact: true }).click();
    await kasir.getByText('Shift dibuka').waitFor();
    log('shift dibuka; tombol Cash-in muncul untuk kasir');
    await kasir.getByRole('button', { name: 'Cash-in', exact: true }).click();
    await kasir.getByLabel('Rekening ditarik').selectOption({ label: 'BCA Operasional' });
    await kasir.getByLabel('Nilai cash-in (Rp)').fill('1000000');
    await kasir.getByLabel('Keterangan cash-in').fill('Untuk gaji malam');
    await kasir.getByRole('button', { name: 'Simpan cash-in' }).click();
    await kasir.getByText('Uang masuk laci dicatat').waitFor();
    await kasir.getByText('Untuk gaji malam').waitFor();
    log('tarik ATM Rp1.000.000 dicatat dari POS');
    const acc = (await (await fetch(`${API}/bank/accounts`, { headers: { authorization: `Bearer ${tok}` } })).json()).data[0];
    assert.equal(acc.bookBalance, 4000000);
    log('saldo buku rekening berkurang menjadi Rp4.000.000');
    await kasir.getByRole('button', { name: 'Batalkan', exact: true }).click();
    assert.equal(await kasir.getByRole('button', { name: 'Batalkan cash-in' }).isDisabled(), true, 'alasan wajib');
    await kasir.getByRole('textbox').last().fill('salah input');
    await kasir.getByRole('button', { name: 'Batalkan cash-in' }).click();
    await kasir.getByText('Cash-in dibatalkan').waitFor();
    log('cash-in dibatalkan dari POS dengan alasan');
    const acc2 = (await (await fetch(`${API}/bank/accounts`, { headers: { authorization: `Bearer ${tok}` } })).json()).data[0];
    assert.equal(acc2.bookBalance, 5000000);
    log('saldo rekening kembali Rp5.000.000');
    await kasir.getByLabel('Rekening tujuan setor').selectOption({ label: 'BCA Operasional' });
    await kasir.getByLabel('Nilai uang keluar (Rp)').fill('50000');
    await kasir.getByLabel('Keterangan uang keluar').fill('Setor omzet');
    await kasir.getByRole('button', { name: 'Simpan uang keluar' }).click();
    await kasir.getByText('Uang keluar laci dicatat').waitFor();
    const acc3 = (await (await fetch(`${API}/bank/accounts`, { headers: { authorization: `Bearer ${tok}` } })).json()).data[0];
    assert.equal(acc3.bookBalance, 5050000);
    log('setor tunai Rp50.000 ke rekening dari POS; saldo rekening Rp5.050.000');
  } finally { await browser.close(); }
})().catch((e) => { console.error('GAGAL', e); process.exit(1); });

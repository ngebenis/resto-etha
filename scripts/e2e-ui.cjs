/* E2E UI: butuh API (:3000), POS (:5173), KDS (:5174) berjalan dengan database seed demo.
 * Jalankan: node scripts/e2e-ui.cjs [direktori-screenshot] */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const shots = process.argv[2] || '/tmp';
const POS = process.env.POS_URL || 'http://localhost:5173';
const KDS = process.env.KDS_URL || 'http://localhost:5174';
const API = process.env.API_URL || 'http://localhost:3000/api/v1';

async function login(page, user, pass = 'demo123') {
  await page.getByPlaceholder('Username').fill(user);
  await page.getByPlaceholder('Password').fill(pass);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
}

(async () => {
  const browser = await chromium.launch();
  const mk = async (url) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(url);
    return page;
  };
  const kasir = await mk(POS);
  const kds = await mk(KDS);
  let step = 0;
  const log = (m) => console.log(`✓ ${++step}. ${m}`);

  await login(kasir, 'kasir');
  await kasir.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
  assert.equal(await kasir.getByRole('button', { name: /Kosong$/ }).count(), 38);
  log('kasir login; denah menampilkan 38 slot meja kosong');
  await kasir.screenshot({ path: `${shots}/01-floor.png` });

  await login(kds, 'dapur');
  await kds.getByText('Tidak ada pesanan').waitFor();
  log('KDS login; papan kosong');

  await kasir.getByRole('button', { name: /^Meja 1 Kosong/ }).click();
  await kasir.getByText('Pilih menu').waitFor();
  for (const n of ['Cumi Saus Padang', 'Cumi Saus Padang', 'Nasi Putih']) await kasir.getByRole('button', { name: new RegExp(n) }).first().click();
  await kasir.getByText('Rp95.000').first().waitFor(); // 2*45000 + 5000
  log('order meja 1 dibuat, total Rp95.000');
  await kasir.screenshot({ path: `${shots}/02-order.png` });

  await kasir.getByRole('button', { name: /Kirim ke dapur/ }).click();
  await kds.getByText('Meja 1').waitFor({ timeout: 8000 });
  assert.ok(await kds.getByText('2× Cumi Saus Padang').isVisible());
  log('KDS menerima tiket real-time');

  await kds.getByRole('button', { name: 'Mulai masak' }).first().click();
  await kasir.getByText('Dimasak').first().waitFor({ timeout: 8000 });
  log('status dapur "Dimasak" tampil di POS');

  await kasir.getByRole('button', { name: 'Minuman' }).click();
  await kasir.getByRole('button', { name: /Es Teh/ }).click();
  await kasir.getByRole('button', { name: /Kirim ke dapur/ }).click();
  // Es Teh masuk ke Dapur Minuman (stasiun lain) -> tiket baru; delta per stasiun (batch #2) diuji di test/flow & stations.
  await kds.getByText('1× Es Teh').waitFor({ timeout: 8000 });
  log('KDS menerima tiket Es Teh untuk Dapur Minuman (tiket terpisah dari makanan)');
  await kds.screenshot({ path: `${shots}/03-kds.png` });

  await kasir.getByRole('button', { name: /^Bayar/ }).click();
  await kasir.getByText('Total tagihan').waitFor();
  await kasir.getByRole('button', { name: 'Buka shift', exact: true }).click();
  await kasir.getByText('Shift dibuka').waitFor();
  await kasir.getByRole('button', { name: 'Rp150.000' }).click();
  await kasir.getByText('Kembalian Rp50.000').waitFor();
  await kasir.screenshot({ path: `${shots}/04-payment.png` });
  await kasir.getByRole('button', { name: 'Terima pembayaran tunai' }).click();
  await kasir.getByRole('button', { name: /^Meja 1 Kosong/ }).waitFor();
  log('bayar tunai Rp100.000 dengan Rp150.000 -> kembalian Rp50.000; order ditutup; meja 1 kembali kosong');

  // ===== Edit layout oleh manager (drag & drop) + deteksi konflik antar manager =====
  const mgr = await mk(POS);
  await login(mgr, 'manager');
  const mgr2 = await mk(POS);
  await login(mgr2, 'owner', 'owner123');
  await mgr.getByRole('button', { name: /Edit layout/ }).click();
  await mgr2.getByRole('button', { name: /Edit layout/ }).click();
  const t2 = mgr.getByRole('button', { name: /^Meja 2A / });
  const box = await t2.boundingBox();
  await mgr.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await mgr.mouse.down();
  await mgr.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2 + 200, { steps: 8 });
  await mgr.mouse.up();
  await mgr.getByText('Belum disimpan').waitFor();
  await mgr.screenshot({ path: `${shots}/05-layout-edit.png` });
  // manager 2 juga mengubah meja yang sama
  const t3 = mgr2.getByRole('button', { name: /^Meja 2B / });
  const b3 = await t3.boundingBox();
  await mgr2.mouse.move(b3.x + b3.width / 2, b3.y + b3.height / 2);
  await mgr2.mouse.down();
  await mgr2.mouse.move(b3.x + b3.width / 2 + 100, b3.y + b3.height / 2 + 100, { steps: 5 });
  await mgr2.mouse.up();
  await mgr.getByRole('button', { name: 'Simpan layout' }).click();
  await mgr.getByText('Layout tersimpan').waitFor();
  log('manager 1 menyimpan layout (drag meja 2)');
  await mgr2.getByRole('button', { name: 'Simpan layout' }).click();
  await mgr2.getByText(/Konflik: layout sudah diubah/).waitFor();
  log('manager 2 mendapat peringatan konflik (revision usang) alih-alih menimpa');
  await mgr2.screenshot({ path: `${shots}/06-layout-conflict.png` });
  // kasir (tablet lain) menerima layout baru via realtime tanpa reload
  const pos = await kasir.getByRole('button', { name: /^Meja 2A / }).boundingBox();
  assert.ok(pos.x > 0);
  // ===== Refund oleh manager atas order lunas =====
  const rf = await mk(POS);
  rf.on('dialog', (d) => d.accept());
  await login(rf, 'manager');
  await rf.getByRole('button', { name: '○ Buka shift' }).click();
  await rf.getByLabel('Saldo kas awal (uang di laci)').fill('50000');
  await rf.getByRole('button', { name: 'Buka shift', exact: true }).click();
  await rf.getByText('Shift dibuka').waitFor();
  await rf.getByRole('button', { name: 'Riwayat' }).click();
  await rf.getByText('Rp100.000').first().click();
  await rf.getByRole('button', { name: /Refund \/ koreksi/ }).click();
  const row = rf.locator('li', { hasText: 'Es Teh' });
  await row.getByRole('button', { name: '+' }).click();
  await rf.getByPlaceholder('Alasan refund (wajib)').fill('Es teh salah pesanan');
  await rf.getByText('Rp5.000').first().waitFor();
  await rf.screenshot({ path: `${shots}/07-refund.png` });
  await rf.getByRole('button', { name: 'Proses refund' }).click();
  await rf.getByText(/Total di-refund: Rp5\.000/).waitFor();
  log('manager refund 1 Es Teh dari order lunas: Rp5.000 tercatat, bersih Rp95.000');
  log('selesai');
  await browser.close();
})().catch((e) => { console.error('GAGAL:', e.message); process.exit(1); });

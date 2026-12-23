const test = require('node:test');
const assert = require('node:assert/strict');
const { EscPos, PAPER_COLS, renderKitchenTicket, renderReceipt, toPrintable, wrapText } = require('../dist/cjs/index.js');

const base = {
  storeName: 'Resto Etha', orderNo: 'A-001', tableLabel: 'Meja 4', printedAt: '14/12/2026 19:05', cashier: 'Kasir',
  items: [{ name: 'Cumi Saus Padang', quantity: 2, unitPrice: 45000, lineTotal: 90000 }, { name: 'Nasi Putih', quantity: 1, unitPrice: 5000, lineTotal: 5000, note: 'tanpa sambal' }],
  subtotal: 95000, discount: 0, charges: [], total: 95000,
};

test('byte dimulai ESC @ dan berakhir perintah potong', () => {
  const b = renderReceipt({ ...base, payment: { method: 'CASH', tendered: 100000, change: 5000 } }, 80).toBytes();
  assert.deepEqual([...b.slice(0, 2)], [0x1b, 0x40]);
  assert.deepEqual([...b.slice(-4)], [0x1d, 0x56, 0x42, 0x00]);
});

test('struk tunai: total, tunai, kembalian; tiap baris tidak melebihi lebar kertas', () => {
  for (const w of [58, 80]) {
    const t = renderReceipt({ ...base, payment: { method: 'CASH', tendered: 100000, change: 5000 } }, w).plainText();
    assert.match(t, /TOTAL\s+Rp95\.000/);
    assert.match(t, /Tunai\s+Rp100\.000/);
    assert.match(t, /Kembali\s+Rp5\.000/);
    for (const l of t.split('\n')) assert.ok(l.length <= PAPER_COLS[w], `"${l}" > ${PAPER_COLS[w]}`);
  }
});

test('struk QRIS tidak memuat tunai/kembalian dan menyebut verifikasi kasir', () => {
  const t = renderReceipt({ ...base, payment: { method: 'QRIS_STATIC', reference: 'TRX123' } }, 80).plainText();
  assert.match(t, /QRIS \(terverifikasi kasir\)/);
  assert.doesNotMatch(t, /Kembali/);
  assert.match(t, /TRX123/);
});

test('cetak ulang diberi tanda SALINAN; diskon dan pajak muncul', () => {
  const t = renderReceipt({ ...base, discount: 5000, charges: [{ name: 'Pajak', rateBps: 1000, amount: 9000 }], total: 99000, copyNo: 2, payment: { method: 'CASH', tendered: 100000, change: 1000 } }, 80).plainText();
  assert.match(t, /SALINAN #2/);
  assert.match(t, /Diskon\s+-Rp5\.000/);
  assert.match(t, /Pajak \(10%\)\s+Rp9\.000/);
});

test('tiket dapur: tambahan, catatan, dan item', () => {
  const t = renderKitchenTicket({ stationName: 'Dapur Utama', orderNo: 'A-001', tableLabel: 'Meja 4', batchNo: 2, printedAt: '19:05', items: [{ name: 'Es Teh', quantity: 3, note: 'kurang manis' }] }, 80).plainText();
  assert.match(t, /TAMBAHAN #2/);
  assert.match(t, /3 x Es Teh/);
  assert.match(t, /CATATAN: kurang manis/);
});

test('karakter non-ASCII disanitasi dan kata panjang dipotong', () => {
  assert.equal(toPrintable('Café — ikan\n'), 'Cafe ? ikan ');
  assert.deepEqual(wrapText('a'.repeat(70), 32).map((l) => l.length), [32, 32, 6]);
  const p = new EscPos(58).text('é'.repeat(5));
  assert.ok(p.toBytes().every((x) => x < 0x80));
});

test('tidak bergantung pada Buffer (modul ini juga berjalan di browser/WebView tablet)', () => {
  const real = globalThis.Buffer;
  const withBuf = renderReceipt({ ...base, payment: { method: 'CASH', tendered: 100000, change: 5000 } }, 80).toBytes();
  try {
    globalThis.Buffer = undefined;
    const noBuf = renderReceipt({ ...base, payment: { method: 'CASH', tendered: 100000, change: 5000 } }, 80).toBytes();
    assert.deepEqual([...noBuf], [...withBuf]);
  } finally { globalThis.Buffer = real; }
});

test('jumlah kolom per printer menimpa nilai otomatis; di luar batas diabaikan', () => {
  const { effectiveCols, renderTestPage } = require('../dist/cjs/index.js');
  assert.equal(effectiveCols(80, null), 48);
  assert.equal(effectiveCols(80, 31), 31);
  assert.equal(effectiveCols(58, 42), 42);
  assert.equal(effectiveCols(80, 5), 48);
  assert.equal(effectiveCols(80, 200), 48);
  assert.equal(new EscPos(80, 31).cols, 31);
  const txt = renderTestPage('X', 80, 't', 31).plainText().split('\n');
  assert.ok(txt.some((l) => l === '1234567890'.repeat(4).slice(0, 31))); // penggaris tepat 31 karakter
  const struk = renderReceipt({ ...base, payment: { method: 'CASH', tendered: 100000, change: 5000 } }, 80, 31).plainText().split('\n');
  assert.ok(struk.every((l) => l.length <= 31), 'tidak ada baris struk melebihi 31 kolom');
});

test('logo: struk memuat perintah bitmap GS v 0 lengkap dan bisa dimatikan', () => {
  const { RECEIPT_LOGO } = require('../dist/cjs/index.js');
  const pay = { method: 'CASH', tendered: 100000, change: 5000 };
  for (const w of [58, 80]) {
    const L = RECEIPT_LOGO[w];
    const with_ = renderReceipt({ ...base, payment: pay }, w).toBytes();
    const without = renderReceipt({ ...base, payment: pay, logo: false }, w).toBytes();
    assert.equal(with_.length - without.length, L.height * L.widthBytes + Math.ceil(L.height / 96) * 8 + 6); // + ESC a (rata tengah) dan ESC a (kembali kiri)
    assert.ok(L.widthBytes * 8 <= (w === 58 ? 384 : 576));
    let cmds = 0; let rows = 0;
    for (let i = 0; i < with_.length - 7; i++) if (with_[i] === 0x1d && with_[i + 1] === 0x76 && with_[i + 2] === 0x30 && with_[i + 3] === 0 && with_[i + 4] === L.widthBytes) { cmds++; rows += with_[i + 6] + (with_[i + 7] << 8); }
    assert.equal(cmds, Math.ceil(L.height / 96)); assert.equal(rows, L.height);
    assert.ok(Array.from(L.dataBase64 ? Buffer.from(L.dataBase64, 'base64') : []).some((b) => b !== 0), 'bitmap tidak kosong');
  }
});

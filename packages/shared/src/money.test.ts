import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateTotals, calculateChange, calculateRefundAmount, formatRupiah, roundHalfUp } from './money.ts';

const svc = { code: 'SERVICE', name: 'Service', kind: 'SERVICE', rateBps: 500, basis: 'SUBTOTAL', isActive: true } as const;
const tax = { code: 'PB1', name: 'Pajak', kind: 'TAX', rateBps: 1000, basis: 'SUBTOTAL_PLUS_SERVICE', isActive: true } as const;

test('tanpa charge aktif total = subtotal - diskon', () => {
  const t = calculateTotals(150000, 10000, [{ ...svc, isActive: false }]);
  assert.equal(t.total, 140000);
  assert.equal(t.charges.length, 0);
});
test('service lalu pajak atas subtotal+service', () => {
  const t = calculateTotals(100000, 0, [tax, svc]);
  assert.equal(t.serviceAmount, 5000);
  assert.equal(t.taxAmount, 10500);
  assert.equal(t.total, 115500);
  assert.equal(t.charges[0].code, 'SERVICE');
});
test('pembulatan half-up', () => {
  assert.equal(roundHalfUp(5, 10), 1);
  assert.equal(roundHalfUp(4, 10), 0);
  const t = calculateTotals(10010, 0, [svc]); // 500.5 -> 501
  assert.equal(t.serviceAmount, 501);
});
test('diskon tidak boleh melebihi subtotal', () => {
  assert.throws(() => calculateTotals(1000, 2000, []));
});
test('kembalian', () => {
  assert.equal(calculateChange(150000, 200000), 50000);
  assert.throws(() => calculateChange(150000, 100000));
});
test('format rupiah', () => {
  assert.equal(formatRupiah(150000), 'Rp150.000');
  assert.equal(formatRupiah(0), 'Rp0');
});

test('refund proporsional dari total akhir; refund terakhir menutup sisa tanpa selisih pembulatan', () => {
  // subtotal 100000, total 115500 (service+pajak), tiga refund 1/3 nilai
  const o = { total: 115500, subtotal: 100000 };
  const a = calculateRefundAmount({ ...o, refundedSoFar: 0 }, 33333, false); // 38499.6 -> 38500
  assert.equal(a, 38500);
  const b = calculateRefundAmount({ ...o, refundedSoFar: a }, 33333, false);
  const c = calculateRefundAmount({ ...o, refundedSoFar: a + b }, 33334, true);
  assert.equal(a + b + c, 115500);
});
test('refund tidak pernah melebihi sisa', () => {
  assert.equal(calculateRefundAmount({ total: 1000, subtotal: 1000, refundedSoFar: 900 }, 1000, false), 100);
});

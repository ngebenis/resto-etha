import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newLocalOrder, withDraftCancelled, withItem, withItemUpdate } from './reducers.ts';

const calc = (sub: number, disc: number) => ({ serviceAmount: 0, taxAmount: 0, charges: [], total: sub - disc });
const base = () => withItem(newLocalOrder('abcd-1', 't1', 4), { id: 'i1', productId: 'p1', name: 'Es Teh', unitPrice: 5000, quantity: 2 }, calc);

test('tambah item menghitung estimasi total dan menandai order lokal', () => {
  const o = base();
  assert.equal(o.subtotal, 10000);
  assert.equal(o.total, 10000);
  assert.equal(o.local, true);
  assert.equal(o.orderNo, 'LOKAL-ABCD');
});
test('menambah item dengan id sama idempoten', () => {
  const o = withItem(base(), { id: 'i1', productId: 'p1', name: 'Es Teh', unitPrice: 5000, quantity: 2 }, calc);
  assert.equal(o.items.length, 1);
});
test('ubah qty dan catatan', () => {
  const o = withItemUpdate(base(), 'i1', { quantity: 3, note: 'dingin' }, calc);
  assert.equal(o.total, 15000);
  assert.equal(o.items[0].note, 'dingin');
  assert.throws(() => withItemUpdate(base(), 'i1', { quantity: 0 }, calc));
});
test('hapus draft memberi status CANCELLED dengan alasan dan tidak dihitung', () => {
  const o = withDraftCancelled(base(), 'i1', calc);
  assert.equal(o.items[0].status, 'CANCELLED');
  assert.equal(o.total, 0);
});
test('item yang sudah dikirim tidak bisa diubah/dibatalkan offline', () => {
  const sent = { ...base(), items: base().items.map((i) => ({ ...i, status: 'SENT' as const })) };
  assert.throws(() => withItemUpdate(sent, 'i1', { quantity: 5 }, calc));
  assert.throws(() => withDraftCancelled(sent, 'i1', calc));
});

test('item dengan modifier menyimpan snapshot dan harga satuan termasuk selisih', () => {
  const o = withItem(newLocalOrder('abcd-2', 't1', 4), { id: 'i2', productId: 'p2', name: 'Cumi', unitPrice: 47000, quantity: 1, modifiers: [{ id: 'm1', name: 'Pedas', priceDelta: 2000 }] }, calc);
  assert.deepEqual(o.items[0].modifiers, [{ id: 'm1', name: 'Pedas', priceDelta: 2000 }]);
  assert.equal(withItemUpdate(o, 'i2', { quantity: 2 }, calc).total, 94000);
});

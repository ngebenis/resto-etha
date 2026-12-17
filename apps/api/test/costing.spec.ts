import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication; let owner: Client; let mgr: Client; let kasir: Client;
const cleanup = async () => { await pool.query('TRUNCATE audit_logs'); };
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await resetState(); await cleanup(); await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); await cleanup(); owner = await new Client(app).login('owner'); mgr = await new Client(app).login('manager'); kasir = await new Client(app).login('kasir'); });

const mkIng = async (name = `Cumi ${randomUUID().slice(0, 4)}`) => (await mgr.post('/inventory/ingredients', { name, baseUnit: 'kg' })).body.data;
const add = (id: string, delta: number, unitCost?: number) => mgr.post('/inventory/adjustments', { id: randomUUID(), ingredientId: id, delta, reason: 'beli uji', ...(unitCost !== undefined ? { unitCost } : {}) });
const use = (id: string, q: number) => mgr.post('/inventory/waste', { id: randomUUID(), ingredientId: id, quantity: q, reason: 'dipakai uji' });
const lastMv = async (id: string) => (await pool.query('SELECT cost_value, cost_unknown_qty, cost_method FROM stock_movements WHERE ingredient_id=$1 ORDER BY created_at DESC, quantity_delta LIMIT 1', [id])).rows[0];
const layers = async (id: string) => (await pool.query('SELECT remaining, unit_cost FROM stock_cost_layers WHERE ingredient_id=$1 ORDER BY received_at, id', [id])).rows;

describe('metode valuasi: rata-rata bergerak (bawaan) dan FIFO', () => {
  it('bawaan AVERAGE: 10 kg @80.000 + 10 kg @100.000 → rata-rata 90.000; keluar 5 kg = 450.000', async () => {
    expect((await mgr.get('/inventory/costing')).body.data.method).toBe('AVERAGE');
    const ing = await mkIng();
    expect((await add(ing.id, 10, 80000)).status).toBe(200);
    expect((await add(ing.id, 10, 100000)).status).toBe(200);
    expect(Number((await pool.query('SELECT avg_cost FROM inventory_balances WHERE ingredient_id=$1', [ing.id])).rows[0].avg_cost)).toBe(90000);
    expect((await use(ing.id, 5)).status).toBe(200);
    const mv = await lastMv(ing.id);
    expect(Number(mv.cost_value)).toBe(450000); expect(mv.cost_method).toBe('AVERAGE'); expect(Number(mv.cost_unknown_qty)).toBe(0);
    const v = (await mgr.get('/inventory/valuation')).body.data;
    expect(v.method).toBe('AVERAGE');
    expect(v.totals.value).toBe(15 * 90000);                  // 1.350.000
    expect(v.totals.fifoValue).toBe(5 * 80000 + 10 * 100000); // lapisan terlama sudah terpakai 5 kg: 1.400.000
  });

  it('FIFO: keluar 5 kg dari lapisan terlama = 400.000; rata-rata tetap dipelihara', async () => {
    const ing = await mkIng();
    expect((await owner.put('/inventory/costing', { method: 'FIFO' })).body.data.method).toBe('FIFO');
    await add(ing.id, 10, 80000); await add(ing.id, 10, 100000);
    await use(ing.id, 5);
    expect(Number((await lastMv(ing.id)).cost_value)).toBe(400000);
    await use(ing.id, 10);                                   // 5 kg @80.000 + 5 kg @100.000
    expect(Number((await lastMv(ing.id)).cost_value)).toBe(900000);
    expect((await layers(ing.id)).map((l) => Number(l.remaining))).toEqual([0, 5]);
    expect(Number((await pool.query('SELECT avg_cost FROM inventory_balances WHERE ingredient_id=$1', [ing.id])).rows[0].avg_cost)).toBe(90000);
  });

  it('ganti metode hanya berlaku ke depan: biaya pergerakan lama tidak berubah; hanya owner; tercatat di audit', async () => {
    const ing = await mkIng();
    await add(ing.id, 10, 80000); await add(ing.id, 10, 100000);
    await use(ing.id, 5);
    const before = Number((await lastMv(ing.id)).cost_value);          // rata-rata: 450.000
    expect((await mgr.put('/inventory/costing', { method: 'FIFO' })).status).toBe(403);
    expect((await kasir.put('/inventory/costing', { method: 'FIFO' })).status).toBe(403);
    expect((await owner.put('/inventory/costing', { method: 'BEBAS' })).status).toBe(400);
    expect((await owner.put('/inventory/costing', { method: 'FIFO' })).status).toBe(200);
    expect((await owner.put('/inventory/costing', { method: 'FIFO' })).status).toBe(200); // idempoten
    await use(ing.id, 5);
    const rows = (await pool.query('SELECT cost_value, cost_method FROM stock_movements WHERE ingredient_id=$1 AND quantity_delta < 0 ORDER BY created_at', [ing.id])).rows;
    expect(Number(rows[0].cost_value)).toBe(before); expect(rows[0].cost_method).toBe('AVERAGE');
    expect(Number(rows[1].cost_value)).toBe(5 * 80000); expect(rows[1].cost_method).toBe('FIFO');
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='inventory.costing_changed'`)).rows[0].n).toBe(1);
    expect((await owner.get('/inventory/costing')).body.data.changedAt).not.toBeNull();
  });

  it('stok tanpa harga (opname awal tanpa harga) tidak dihitung nol: ditandai belum diisi; harga opsional', async () => {
    const ing = await mkIng();
    expect((await mgr.post('/inventory/opname', { id: randomUUID(), lines: [{ ingredientId: ing.id, countedQuantity: 10 }] })).status).toBe(200); // tanpa unitCost: tidak wajib
    let v = (await mgr.get('/inventory/valuation')).body.data;
    expect(v.rows[0].costMissing).toBe(true); expect(v.rows[0].unknownQuantity).toBe(10); expect(v.totals.value).toBe(0); expect(v.totals.ingredientsMissingCost).toBe(1);
    await use(ing.id, 4);
    const mv = await lastMv(ing.id);
    expect(Number(mv.cost_value)).toBe(0); expect(Number(mv.cost_unknown_qty)).toBe(4);
    await add(ing.id, 10, 50000);                                  // 6 kg tanpa harga + 10 kg @50.000
    v = (await mgr.get('/inventory/valuation')).body.data;
    expect(v.rows[0].unknownQuantity).toBe(6); expect(v.rows[0].knownQuantity).toBe(10); expect(v.totals.value).toBe(500000); expect(v.rows[0].costMissing).toBe(true);
    await use(ing.id, 8);                                          // FIFO fisik: 6 tanpa harga + 2 berharga
    const m2 = await lastMv(ing.id);
    expect(Number(m2.cost_unknown_qty)).toBe(6); expect(Number(m2.cost_value)).toBe(2 * 50000);
  });

  it('opname dengan harga opsional mengisi lapisan; selisih kurang dinilai; kirim ulang idempoten', async () => {
    const ing = await mkIng();
    const oid = randomUUID();
    await mgr.post('/inventory/opname', { id: oid, lines: [{ ingredientId: ing.id, countedQuantity: 10, unitCost: 70000 }] });
    await mgr.post('/inventory/opname', { id: oid, lines: [{ ingredientId: ing.id, countedQuantity: 10, unitCost: 70000 }] });
    expect((await layers(ing.id)).length).toBe(1);
    await mgr.post('/inventory/opname', { id: randomUUID(), lines: [{ ingredientId: ing.id, countedQuantity: 7 }] });
    expect(Number((await lastMv(ing.id)).cost_value)).toBe(3 * 70000);
    const id = randomUUID();
    const body = { id, ingredientId: ing.id, delta: 2, reason: 'koreksi uji', unitCost: 60000 };
    await mgr.post('/inventory/adjustments', body); await mgr.post('/inventory/adjustments', body);
    expect((await layers(ing.id)).length).toBe(2);
  });

  it('penerimaan barang (PO) membawa harga per satuan dasar ke lapisan dan rata-rata', async () => {
    const sup = (await mgr.post('/suppliers', { name: 'Pak Haji Ikan' })).body.data;
    const ing = (await mgr.post('/inventory/ingredients', { name: `Udang ${randomUUID().slice(0, 4)}`, baseUnit: 'g' })).body.data;
    await mgr.put(`/inventory/ingredients/${ing.id}/units`, { unitCode: 'kg', factorToBase: 1000 });
    const poId = randomUUID();
    const po = (await mgr.post('/purchasing/orders', { id: poId, supplierId: sup.id, items: [{ ingredientId: ing.id, unitCode: 'kg', quantity: 10, unitPrice: 85000 }] })).body.data;
    await mgr.post(`/purchasing/orders/${poId}/submit`);
    expect((await mgr.post(`/purchasing/orders/${poId}/receive`, { id: randomUUID(), items: [{ poItemId: po.items[0].id, quantity: 10 }] })).status).toBe(200);
    expect(Number((await pool.query('SELECT avg_cost FROM inventory_balances WHERE ingredient_id=$1', [ing.id])).rows[0].avg_cost)).toBe(85);
    expect((await mgr.get('/inventory/valuation')).body.data.totals.value).toBe(850000);
  });
});

describe('HPP penjualan, pembatalan, refund, dan laporan', () => {
  async function setup() {
    const ing = await mkIng('Cumi HPP');
    await add(ing.id, 10, 100000);
    const pid = await productId('Cumi Saus Padang');
    await mgr.put(`/recipes/${pid}`, { items: [{ ingredientId: ing.id, quantity: 0.2 }] });
    await mgr.post(`/recipes/${pid}/confirm`);
    return { ing, pid };
  }
  const send = async (table: number, pid: string, qty: number) => {
    const orderId = randomUUID(); const itemId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(table) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: itemId, productId: pid, quantity: qty }] });
    expect((await kasir.post(`/orders/${orderId}/send`)).status).toBe(200);
    return { orderId, itemId };
  };

  it('biaya konsumsi tercatat pada item; batal sebelum matang mengembalikan stok dengan biaya yang sama', async () => {
    const { ing, pid } = await setup();
    const o = await send(1, pid, 2);                                   // 0,4 kg x 100.000 = 40.000
    const c = (await pool.query('SELECT cost_value, cost_unknown_qty FROM item_consumptions WHERE order_item_id=$1', [o.itemId])).rows[0];
    expect(Number(c.cost_value)).toBe(40000); expect(Number(c.cost_unknown_qty)).toBe(0);
    expect((await mgr.post(`/orders/${o.orderId}/items/${o.itemId}/cancel`, { reason: 'salah pesan' })).status).toBe(200);
    const bal = Number((await pool.query('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [ing.id])).rows[0].quantity);
    expect(bal).toBe(10);
    const ret = (await pool.query(`SELECT unit_cost, quantity_delta FROM stock_movements WHERE ingredient_id=$1 AND kind='SALE_RETURN'`, [ing.id])).rows;
    expect(ret.length).toBe(1); expect(Number(ret[0].unit_cost)).toBe(100000);
    expect((await mgr.get('/inventory/valuation')).body.data.totals.value).toBe(1000000);
    const ic = (await pool.query('SELECT returned_cost_value FROM item_consumptions WHERE order_item_id=$1', [o.itemId])).rows[0];
    expect(Number(ic.returned_cost_value)).toBe(40000);
  });

  it('laporan HPP: penjualan bersih - HPP; produk tanpa resep ditandai belum lengkap; kerugian stok dinilai', async () => {
    const { ing, pid } = await setup();
    const o = await send(1, pid, 2);
    const nasi = await send(2, await productId('Nasi Putih'), 1);   // tanpa resep
    await mgr.post(`/orders/${o.orderId}/checkout`); await mgr.post(`/orders/${nasi.orderId}/checkout`);
    await mgr.post('/cash-sessions/open', { openingCash: 0 });
    for (const od of [o, nasi]) {
      const t = (await mgr.get(`/orders/${od.orderId}`)).body.data.total;
      expect((await mgr.post('/payments', { id: randomUUID(), orderId: od.orderId, method: 'CASH', tenderedAmount: t })).status).toBe(200);
    }
    await use(ing.id, 1);                                              // buang 1 kg = 100.000
    const rep = (await mgr.get('/reports/cogs')).body.data;
    const cumi = rep.rows.find((r: { name: string }) => r.name === 'Cumi Saus Padang');
    const nasiRow = rep.rows.find((r: { name: string }) => r.name === 'Nasi Putih');
    expect(cumi.cost).toBe(40000); expect(cumi.margin).toBe(cumi.net - 40000); expect(cumi.complete).toBe(true);
    expect(nasiRow.cost).toBe(0); expect(nasiRow.noRecipeQuantity).toBe(1); expect(nasiRow.complete).toBe(false);
    expect(rep.totals.productsIncomplete).toBe(1);
    expect(rep.totals.lossValue).toBe(100000);
    expect(rep.method).toBe('AVERAGE');
    expect(rep.stock.totals.value).toBe(Math.round((10 - 0.4 - 1) * 100000));
    expect((await kasir.get('/reports/cogs')).status).toBe(403);
    for (const f of ['pdf', 'xlsx', 'csv']) { const r = await mgr.get(`/reports/cogs/${f}`); expect(r.status).toBe(200); expect(r.body.data.bytes).toBeGreaterThan(100); }
  });
  it('refund RESTOCK sebagian mengembalikan bahan dengan biaya yang sama; HPP bersih berkurang proporsional', async () => {
    const { ing, pid } = await setup();                                  // 10 kg @100.000
    const o = await send(1, pid, 2);                                     // 0,4 kg = 40.000
    await kasir.post(`/orders/${o.orderId}/checkout`);
    const t = (await kasir.get(`/orders/${o.orderId}`)).body.data.total;
    await kasir.post('/cash-sessions/open', { openingCash: 0 });
    await kasir.post('/payments', { id: randomUUID(), orderId: o.orderId, method: 'CASH', tenderedAmount: t });
    await mgr.post('/cash-sessions/open', { openingCash: 1_000_000 });
    const rf = await mgr.post(`/orders/${o.orderId}/refunds`, { id: randomUUID(), reason: 'Pelanggan batal', items: [{ orderItemId: o.itemId, quantity: 1, disposition: 'RESTOCK' }] });
    expect(rf.status).toBe(200);
    const ret = (await pool.query(`SELECT unit_cost, quantity_delta FROM stock_movements WHERE ingredient_id=$1 AND kind='SALE_RETURN'`, [ing.id])).rows;
    expect(Number(ret[0].unit_cost)).toBe(100000); expect(Number(ret[0].quantity_delta)).toBeCloseTo(0.2, 3);
    const rep = (await mgr.get('/reports/cogs')).body.data;
    expect(rep.rows.find((r: { name: string }) => r.name === 'Cumi Saus Padang').cost).toBe(20000);
    expect((await mgr.get('/inventory/valuation')).body.data.totals.value).toBe(Math.round((10 - 0.2) * 100000));
  });
});

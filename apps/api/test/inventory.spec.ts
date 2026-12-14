import { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { Client, pool, resetState, startApp } from './helpers';

let app: INestApplication;
let mgr: Client;
let kasir: Client;
let gudang: Client;

beforeAll(async () => {
  app = await startApp();
  // pengguna dengan role Inventory (punya izin waste, tanpa izin approve)
  const store = (await pool.query<{ id: string }>('SELECT id FROM stores LIMIT 1')).rows[0].id;
  const u = (await pool.query<{ id: string }>(`INSERT INTO users(store_id, username, full_name, password_hash) VALUES ($1,'gudang','Gudang (tes)',$2)
    ON CONFLICT (store_id, username) DO UPDATE SET is_active=true RETURNING id`, [store, await bcrypt.hash('demo123', 4)])).rows[0].id;
  await pool.query(`INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE code='INVENTORY' AND store_id=$2 ON CONFLICT DO NOTHING`, [u, store]);
});
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  mgr = await new Client(app).login('manager');
  kasir = await new Client(app).login('kasir');
  gudang = await new Client(app).login('gudang');
});

const mkIng = async (name: string, baseUnit = 'g', extra: object = {}) => (await mgr.post('/inventory/ingredients', { name, baseUnit, ...extra })).body.data as { id: string; quantity: number };
const balance = async (id: string) => (await pool.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1', [id])).rows[0]?.quantity ?? 0;
const opening = (id: string, qty: number) => mgr.post('/inventory/opname', { id: randomUUID(), note: 'saldo awal', lines: [{ ingredientId: id, countedQuantity: qty }] });

describe('izin', () => {
  it('kasir tidak bisa melihat/mengubah stok; gudang bisa waste tetapi tidak adjust/opname', async () => {
    expect((await kasir.get('/inventory/ingredients')).status).toBe(403);
    const ing = await mkIng('Udang', 'g');
    await opening(ing.id, 1000);
    expect((await gudang.get('/inventory/ingredients')).status).toBe(200);
    expect((await gudang.post('/inventory/waste', { id: randomUUID(), ingredientId: ing.id, quantity: 10, reason: 'busuk' })).status).toBe(200);
    expect((await gudang.post('/inventory/adjustments', { id: randomUUID(), ingredientId: ing.id, delta: 5, reason: 'koreksi' })).status).toBe(403);
    expect((await gudang.post('/inventory/opname', { id: randomUUID(), lines: [{ ingredientId: ing.id, countedQuantity: 1 }] })).status).toBe(403);
  });
});

describe('bahan, satuan, saldo awal', () => {
  it('membuat bahan, menolak duplikat & satuan tak dikenal; konversi eksplisit', async () => {
    const ing = await mkIng('Cumi', 'g', { minStock: 500 });
    expect((await mgr.post('/inventory/ingredients', { name: 'Cumi', baseUnit: 'g' })).body.error.code).toBe('INGREDIENT_EXISTS');
    expect((await mgr.post('/inventory/ingredients', { name: 'X', baseUnit: 'karung' })).body.error.code).toBe('UNIT_NOT_FOUND');
    const r = await mgr.put(`/inventory/ingredients/${ing.id}/units`, { unitCode: 'kg', factorToBase: 1000 });
    expect(r.body.data.units).toEqual([{ unitCode: 'kg', factorToBase: 1000 }]);
    expect((await mgr.put(`/inventory/ingredients/${ing.id}/units`, { unitCode: 'g', factorToBase: 1 })).status).toBe(400);
  });

  it('opname pertama menjadi OPENING, berikutnya OPNAME; kirim ulang id yang sama tidak mengubah apa pun', async () => {
    const ing = await mkIng('Kerang');
    const id = randomUUID();
    const body = { id, note: 'hitung awal', lines: [{ ingredientId: ing.id, countedQuantity: 2500 }] };
    const r1 = await mgr.post('/inventory/opname', body);
    expect(r1.body.data.changed[0].kind).toBe('OPENING');
    expect((await mgr.post('/inventory/opname', body)).body.data.duplicate).toBe(true);
    expect(await balance(ing.id)).toBe(2500);
    const r2 = await mgr.post('/inventory/opname', { id: randomUUID(), lines: [{ ingredientId: ing.id, countedQuantity: 2300 }] });
    expect(r2.body.data.changed[0]).toMatchObject({ kind: 'OPNAME', before: 2500, after: 2300 });
    const card = (await mgr.get(`/inventory/ingredients/${ing.id}/movements`)).body.data.movements;
    expect(card.map((m: { kind: string; quantityDelta: number; balanceAfter: number }) => [m.kind, m.quantityDelta, m.balanceAfter])).toEqual([['OPNAME', -200, 2300], ['OPENING', 2500, 2500]]);
  });

  it('hitungan yang sama dengan saldo tidak membuat movement', async () => {
    const ing = await mkIng('Baso');
    await opening(ing.id, 100);
    const r = await mgr.post('/inventory/opname', { id: randomUUID(), lines: [{ ingredientId: ing.id, countedQuantity: 100 }] });
    expect(r.body.data.changed).toHaveLength(0);
    expect((await pool.query('SELECT count(*)::int n FROM stock_movements WHERE ingredient_id=$1', [ing.id])).rows[0].n).toBe(1);
  });
});

describe('waste & penyesuaian', () => {
  it('waste wajib alasan, tidak boleh membuat stok negatif, idempoten', async () => {
    const ing = await mkIng('Ayam');
    await opening(ing.id, 1000);
    expect((await mgr.post('/inventory/waste', { id: randomUUID(), ingredientId: ing.id, quantity: 5, reason: 'x' })).status).toBe(400);
    expect((await mgr.post('/inventory/waste', { id: randomUUID(), ingredientId: ing.id, quantity: 1001, reason: 'tumpah' })).body.error.code).toBe('INSUFFICIENT_STOCK');
    const id = randomUUID();
    const w = { id, ingredientId: ing.id, quantity: 100, reason: 'kedaluwarsa' };
    expect((await mgr.post('/inventory/waste', w)).body.data.balanceAfter).toBe(900);
    const again = await mgr.post('/inventory/waste', w);
    expect(again.body.data.duplicate).toBe(true);
    expect(await balance(ing.id)).toBe(900);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='inventory.waste'`)).rows[0].n).toBe(1);
  });

  it('adjustment oleh approver: tercatat dengan alasan, approved_by, audit; delta nol ditolak', async () => {
    const ing = await mkIng('Kuwe');
    await opening(ing.id, 500);
    expect((await mgr.post('/inventory/adjustments', { id: randomUUID(), ingredientId: ing.id, delta: 0, reason: 'nol' })).status).toBe(400);
    const r = await mgr.post('/inventory/adjustments', { id: randomUUID(), ingredientId: ing.id, delta: -50, reason: 'salah timbang' });
    expect(r.body.data.balanceAfter).toBe(450);
    const m = (await pool.query(`SELECT approved_by, reason FROM stock_movements WHERE kind='ADJUSTMENT'`)).rows[0];
    expect(m.approved_by).not.toBeNull();
    expect(m.reason).toBe('salah timbang');
  });

  it('dua waste bersamaan: satu berhasil, satu INSUFFICIENT_STOCK, saldo tidak pernah negatif', async () => {
    const ing = await mkIng('Baronang');
    await opening(ing.id, 10);
    const [a, b] = await Promise.all([
      mgr.post('/inventory/waste', { id: randomUUID(), ingredientId: ing.id, quantity: 6, reason: 'tumpah A' }),
      mgr.post('/inventory/waste', { id: randomUUID(), ingredientId: ing.id, quantity: 6, reason: 'tumpah B' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await balance(ing.id)).toBe(4);
  });

  it('movement append-only: UPDATE/DELETE ditolak database', async () => {
    const ing = await mkIng('Es');
    await opening(ing.id, 10);
    await expect(pool.query(`UPDATE stock_movements SET reason='x'`)).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`DELETE FROM stock_movements`)).rejects.toMatchObject({ code: '23514' });
  });

  it('desimal tidak menumpuk galat: 0,1 + 0,2 = 0,3 tepat', async () => {
    const ing = await mkIng('Garam', 'kg');
    await opening(ing.id, 0.1);
    await mgr.post('/inventory/adjustments', { id: randomUUID(), ingredientId: ing.id, delta: 0.2, reason: 'tambah' });
    expect(await balance(ing.id)).toBe(0.3);
    expect((await mgr.post('/inventory/waste', { id: randomUUID(), ingredientId: ing.id, quantity: 0.0001, reason: 'terlalu kecil' })).status).toBe(400);
  });

  it('peringatan stok minimum', async () => {
    const a = await mkIng('Minyak', 'l', { minStock: 5 });
    const b = await mkIng('Gula', 'kg', { minStock: 2 });
    await opening(a.id, 3); await opening(b.id, 10);
    const alerts = (await mgr.get('/inventory/alerts')).body.data;
    expect(alerts.map((x: { name: string }) => x.name)).toEqual(['Minyak']);
    expect((await mgr.get('/inventory/ingredients?lowOnly=true')).body.data).toHaveLength(1);
  });
});

describe('supplier, purchase order, penerimaan barang', () => {
  async function setup() {
    const sup = (await mgr.post('/suppliers', { name: 'Pak Haji Ikan' })).body.data;
    const udang = await mkIng('Udang', 'g');
    await mgr.put(`/inventory/ingredients/${udang.id}/units`, { unitCode: 'kg', factorToBase: 1000 });
    const poId = randomUUID();
    const po = await mgr.post('/purchasing/orders', { id: poId, supplierId: sup.id, items: [{ ingredientId: udang.id, unitCode: 'kg', quantity: 10, unitPrice: 85000 }] });
    expect(po.status).toBe(200);
    return { sup, udang, poId, po: po.body.data };
  }

  it('alur penuh: draft → submit → terima parsial → terima sisa; stok & biaya per satuan dasar benar', async () => {
    const { udang, poId, po } = await setup();
    expect(po.status).toBe('DRAFT');
    expect(po.poNo).toMatch(/^PO-\d{6}-001$/);
    expect(po.total).toBe(850000);
    expect((await mgr.post(`/purchasing/orders/${poId}/receive`, { id: randomUUID(), items: [{ poItemId: po.items[0].id, quantity: 1 }] })).body.error.code).toBe('PO_NOT_RECEIVABLE');
    expect((await mgr.post(`/purchasing/orders/${poId}/submit`)).body.data.status).toBe('SUBMITTED');

    const r1id = randomUUID();
    const r1 = await mgr.post(`/purchasing/orders/${poId}/receive`, { id: r1id, items: [{ poItemId: po.items[0].id, quantity: 4 }] });
    expect(r1.body.data.status).toBe('PARTIALLY_RECEIVED');
    expect(await balance(udang.id)).toBe(4000);
    // kirim ulang penerimaan yang sama: tidak menambah stok
    await mgr.post(`/purchasing/orders/${poId}/receive`, { id: r1id, items: [{ poItemId: po.items[0].id, quantity: 4 }] });
    expect(await balance(udang.id)).toBe(4000);
    const mv = (await pool.query(`SELECT unit_cost, quantity_delta FROM stock_movements WHERE kind='RECEIPT'`)).rows;
    expect(mv).toHaveLength(1);
    expect(mv[0]).toMatchObject({ unit_cost: 85, quantity_delta: 4000 }); // Rp85.000/kg = Rp85/g

    expect((await mgr.post(`/purchasing/orders/${poId}/receive`, { id: randomUUID(), items: [{ poItemId: po.items[0].id, quantity: 6.5 }] })).body.error.code).toBe('RECEIVE_EXCEEDS_ORDER');
    expect((await mgr.post(`/purchasing/orders/${poId}/cancel`, { reason: 'batal saja' })).body.error.code).toBe('PO_HAS_RECEIPTS');
    const r2 = await mgr.post(`/purchasing/orders/${poId}/receive`, { id: randomUUID(), items: [{ poItemId: po.items[0].id, quantity: 6 }] });
    expect(r2.body.data.status).toBe('RECEIVED');
    expect(await balance(udang.id)).toBe(10000);
    expect(r2.body.data.receipts).toHaveLength(2);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='purchasing.goods_received'`)).rows[0].n).toBe(2);
  });

  it('satuan tanpa konversi terdaftar ditolak; DRAFT bisa diubah, setelah submit tidak', async () => {
    const { sup, udang, poId } = await setup();
    const bad = await mgr.post('/purchasing/orders', { id: randomUUID(), supplierId: sup.id, items: [{ ingredientId: udang.id, unitCode: 'l', quantity: 1, unitPrice: 1000 }] });
    expect(bad.body.error.code).toBe('UNIT_NOT_CONVERTIBLE');
    const patched = await mgr.patch(`/purchasing/orders/${poId}`, { note: 'urgent', items: [{ ingredientId: udang.id, unitCode: 'g', quantity: 500, unitPrice: 90 }] });
    expect(patched.body.data.items[0]).toMatchObject({ unitCode: 'g', quantity: 500 });
    await mgr.post(`/purchasing/orders/${poId}/submit`);
    expect((await mgr.patch(`/purchasing/orders/${poId}`, { note: 'x' })).body.error.code).toBe('PO_NOT_DRAFT');
  });

  it('PO kosong tidak bisa diajukan; kirim ulang create dengan id sama tidak membuat PO kedua; batal butuh alasan', async () => {
    const { sup, udang, poId } = await setup();
    const again = await mgr.post('/purchasing/orders', { id: poId, supplierId: sup.id, items: [{ ingredientId: udang.id, unitCode: 'kg', quantity: 10, unitPrice: 85000 }] });
    expect(again.status).toBe(200);
    expect((await pool.query('SELECT count(*)::int n FROM purchase_orders')).rows[0].n).toBe(1);
    expect((await mgr.post(`/purchasing/orders/${poId}/cancel`, { reason: 'x' })).status).toBe(400);
    const c = await mgr.post(`/purchasing/orders/${poId}/cancel`, { reason: 'salah supplier' });
    expect(c.body.data.status).toBe('CANCELLED');
    expect((await mgr.post(`/purchasing/orders/${poId}/submit`)).body.error.code).toBe('PO_NOT_DRAFT');
  });

  it('izin: kasir 403; gudang boleh membuat PO; supplier nonaktif tidak bisa dipakai', async () => {
    expect((await kasir.get('/purchasing/orders')).status).toBe(403);
    const sup = (await mgr.post('/suppliers', { name: 'S1' })).body.data;
    expect((await mgr.post('/suppliers', { name: 'S1' })).body.error.code).toBe('SUPPLIER_EXISTS');
    const ing = await mkIng('Kangkung', 'g');
    await mgr.patch(`/suppliers/${sup.id}`, { isActive: false });
    expect((await gudang.post('/purchasing/orders', { id: randomUUID(), supplierId: sup.id, items: [{ ingredientId: ing.id, unitCode: 'g', quantity: 1, unitPrice: 10 }] })).body.error.code).toBe('SUPPLIER_INACTIVE');
    await mgr.patch(`/suppliers/${sup.id}`, { isActive: true });
    expect((await gudang.post('/purchasing/orders', { id: randomUUID(), supplierId: sup.id, items: [{ ingredientId: ing.id, unitCode: 'g', quantity: 1, unitPrice: 10 }] })).status).toBe(200);
  });
});

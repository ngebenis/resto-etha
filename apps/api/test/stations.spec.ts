import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let kasir: Client; let mgr: Client; let dapur: Client;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => { await resetState(); kasir = await new Client(app).login('kasir'); mgr = await new Client(app).login('manager'); dapur = await new Client(app).login('dapur'); });

describe('dapur minuman', () => {
  it('seed: dua stasiun; minuman ke Dapur Minuman, makanan ke Dapur Utama', async () => {
    const st = (await dapur.get('/kitchen/stations')).body.data.map((s: { name: string }) => s.name);
    expect(st).toEqual(['Dapur Minuman', 'Dapur Utama']);
    const rows = (await pool.query(`SELECT p.name, s.name AS station FROM products p JOIN kitchen_stations s ON s.id=p.station_id WHERE p.name IN ('Es Teh','Cumi Saus Padang')`)).rows;
    expect(rows.find((r) => r.name === 'Es Teh').station).toBe('Dapur Minuman');
    expect(rows.find((r) => r.name === 'Cumi Saus Padang').station).toBe('Dapur Utama');
  });

  it('satu order campuran menghasilkan dua tiket terpisah per stasiun; filter stasiun di KDS', async () => {
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(3) });
    await kasir.post(`/orders/${orderId}/items`, { items: [
      { id: randomUUID(), productId: await productId('Cumi Saus Padang'), quantity: 1 },
      { id: randomUUID(), productId: await productId('Es Teh'), quantity: 2 }] });
    await kasir.post(`/orders/${orderId}/send`);
    const all = (await dapur.get('/kitchen/tickets')).body.data;
    expect(all).toHaveLength(2);
    const stations = (await dapur.get('/kitchen/stations')).body.data as { id: string; name: string }[];
    const bar = stations.find((s) => s.name === 'Dapur Minuman')!; const main = stations.find((s) => s.name === 'Dapur Utama')!;
    const barT = (await dapur.get(`/kitchen/tickets?stationId=${bar.id}`)).body.data;
    expect(barT).toHaveLength(1);
    expect(barT[0].items.map((i: { name: string }) => i.name)).toEqual(['Es Teh']);
    const mainT = (await dapur.get(`/kitchen/tickets?stationId=${main.id}`)).body.data;
    expect(mainT[0].items.map((i: { name: string }) => i.name)).toEqual(['Cumi Saus Padang']);
  });

  it('menu: pilih stasiun saat buat/ubah produk; produk baru default Dapur Utama; stasiun tak dikenal 404', async () => {
    const cat = (await mgr.get('/menu/catalog')).body.data.categories[0].id;
    const stations = (await dapur.get('/kitchen/stations')).body.data as { id: string; name: string }[];
    const bar = stations.find((s) => s.name === 'Dapur Minuman')!; const main = stations.find((s) => s.name === 'Dapur Utama')!;
    const p1 = (await mgr.post('/menu/products', { categoryId: cat, name: 'Produk Uji A', price: 1000 })).body.data;
    expect((await pool.query('SELECT station_id FROM products WHERE id=$1', [p1.id])).rows[0].station_id).toBe(main.id);
    const p2 = (await mgr.post('/menu/products', { categoryId: cat, name: 'Produk Uji B', price: 1000, stationId: bar.id })).body.data;
    expect((await pool.query('SELECT station_id FROM products WHERE id=$1', [p2.id])).rows[0].station_id).toBe(bar.id);
    expect((await mgr.patch(`/menu/products/${p1.id}`, { stationId: bar.id })).body.data.stationId).toBe(bar.id);
    expect((await mgr.patch(`/menu/products/${p1.id}`, { stationId: randomUUID() })).status).toBe(404);
    expect((await kasir.patch(`/menu/products/${p1.id}`, { stationId: main.id })).status).toBe(403);
    expect((await mgr.get('/menu/catalog')).body.data.products.find((p: { id: string }) => p.id === p1.id).stationId).toBe(bar.id);
    await pool.query(`DELETE FROM product_price_history WHERE product_id IN ($1,$2)`, [p1.id, p2.id]);
    await pool.query(`DELETE FROM products WHERE id IN ($1,$2)`, [p1.id, p2.id]);
  });
});

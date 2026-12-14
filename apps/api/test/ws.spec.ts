import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { io, Socket } from 'socket.io-client';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
beforeAll(async () => { app = await startApp(); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(resetState);

function connect(token: string): Promise<Socket> {
  const port = (app.getHttpServer().address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const s = io(`http://localhost:${port}`, { path: '/ws', auth: { token }, transports: ['websocket'], reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}
const once = (s: Socket, ev: string) => new Promise<{ eventType: string; entityId: string; storeId: string; eventId: string; occurredAt: string; payload: Record<string, unknown> }>((res) => s.once(ev, res));

describe('WebSocket real-time', () => {
  it('KDS menerima tiket & perubahan status; semua tablet menerima perubahan status meja dan layout', async () => {
    const kasir = await new Client(app).login('kasir');
    const dapur = await new Client(app).login('dapur');
    const manager = await new Client(app).login('manager');
    const kds = await connect(dapur.token);
    const tablet2 = await connect((await new Client(app).login('kasir')).token);

    const tableEv = once(tablet2, 'table.status.changed');
    const orderId = randomUUID();
    const t = await tableId(14);
    await kasir.post('/orders', { id: orderId, tableId: t });
    const te = await tableEv;
    expect(te.payload).toMatchObject({ tableId: t, status: 'OCCUPIED' });
    expect(te.eventId && te.occurredAt && te.storeId).toBeTruthy();

    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Es Teh'), quantity: 1 }] });
    const ticketEv = once(kds, 'kitchen.ticket.created');
    await kasir.post(`/orders/${orderId}/send`);
    expect((await ticketEv).payload).toMatchObject({ orderId, additional: false });

    const kid = (await dapur.get('/kitchen/tickets')).body.data[0].items[0].id;
    const stEv = once(kds, 'kitchen.item.status.changed');
    await dapur.patch(`/kitchen/items/${kid}/status`, { status: 'PREPARING' });
    expect((await stEv).payload).toMatchObject({ status: 'PREPARING' });

    const layoutEv = once(tablet2, 'table.layout.updated');
    const base = (await manager.get('/tables/layout')).body.data;
    await manager.put('/tables/layout', { baseRevision: base.revision, tables: [{ id: base.tables[0].id, positionX: 700, positionY: 20, width: 100, height: 100, shape: 'ROUND' }] });
    expect((await layoutEv).payload).toMatchObject({ revision: base.revision + 1 });
    kds.close();
    tablet2.close();
  });

  it('koneksi tanpa token valid ditolak', async () => {
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const s = io(`http://localhost:${port}`, { path: '/ws', auth: { token: 'bogus' }, transports: ['websocket'], reconnection: false });
    const reason = await new Promise<string>((res) => s.on('disconnect', res));
    expect(reason).toBeDefined();
    s.close();
  });
});

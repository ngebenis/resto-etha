import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createServer, Server } from 'node:net';
import { PrintService } from '../src/modules/printing/printing.module';
import { Client, pool, productId, resetState, startApp, tableId } from './helpers';

let app: INestApplication;
let svc: PrintService;
let kasir: Client;
let manager: Client;

/** Printer tiruan: soket TCP yang menampung semua byte yang diterima. */
class FakePrinter {
  received: Buffer[] = [];
  server!: Server;
  port = 0;
  async start(port = 0) {
    this.server = createServer((s) => { s.on('data', (d) => this.received.push(d)); });
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r));
    this.port = (this.server.address() as { port: number }).port;
    return this;
  }
  stop() { return new Promise<void>((r) => this.server.close(() => r())); }
  text() { return Buffer.concat(this.received).toString('latin1'); }
}

beforeAll(async () => { app = await startApp(); svc = app.get(PrintService); });
afterAll(async () => { await app.close(); await pool.end(); });
beforeEach(async () => {
  await resetState();
  kasir = await new Client(app).login('kasir');
  manager = await new Client(app).login('manager');
});

const addPrinter = (p: Record<string, unknown>) => manager.post('/printers', { host: '127.0.0.1', ...p });
const stationId = async () => (await pool.query<{ id: string }>(`SELECT id FROM kitchen_stations WHERE name='Dapur Utama'`)).rows[0].id;
async function jobsFor(orderId: string) { return (await kasir.get(`/print-jobs?orderId=${orderId}`)).body.data as { id: string; kind: string; status: string; attempts: number; lastError: string | null; isReprint: boolean }[]; }
async function waitFor<T>(fn: () => Promise<T | false>, ms = 4000): Promise<T> {
  const t = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout menunggu kondisi'); await new Promise((r) => setTimeout(r, 50)); }
}
async function orderReadyToPay() {
  const orderId = randomUUID();
  await kasir.post('/orders', { id: orderId, tableId: await tableId(3) });
  await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Cumi Saus Padang'), quantity: 2 }] });
  await kasir.post(`/orders/${orderId}/send`);
  const total = (await kasir.post(`/orders/${orderId}/checkout`)).body.data.total as number;
  if (!(await kasir.get('/cash-sessions/current')).body.data) await kasir.post('/cash-sessions/open', { openingCash: 0 });
  return { orderId, total };
}
const payCash = (orderId: string, tendered: number) => kasir.post('/payments', { id: randomUUID(), orderId, method: 'CASH', tenderedAmount: tendered });

describe('konfigurasi printer', () => {
  it('kasir tidak boleh mengelola printer (403) dan manager boleh', async () => {
    expect((await kasir.post('/printers', { name: 'X', role: 'RECEIPT', host: '127.0.0.1' })).status).toBe(403);
    expect((await addPrinter({ name: 'Kasir', role: 'RECEIPT' })).status).toBe(200);
    expect((await kasir.get('/printers')).status).toBe(403);
  });
  it('menolak host di luar jaringan lokal / bukan IPv4 (anti-SSRF), printer dapur wajib stasiun', async () => {
    expect((await manager.post('/printers', { name: 'A', role: 'RECEIPT', host: '8.8.8.8' })).body.error.code).toBe('PRINTER_HOST_NOT_ALLOWED');
    expect((await manager.post('/printers', { name: 'B', role: 'RECEIPT', host: 'evil.example.com' })).status).toBe(400);
    expect((await manager.post('/printers', { name: 'C', role: 'KITCHEN', host: '192.168.1.50' })).body.error.code).toBe('STATION_REQUIRED');
    expect((await manager.post('/printers', { name: 'D', role: 'RECEIPT', host: '192.168.1.50', port: 70000 })).status).toBe(400);
    expect((await manager.post('/printers', { name: 'E', role: 'RECEIPT', host: '192.168.1.50' })).status).toBe(200);
    expect((await manager.post('/printers', { name: 'E', role: 'RECEIPT', host: '192.168.1.51' })).body.error.code).toBe('PRINTER_NAME_EXISTS');
  });
  it('cetak tes mengirim halaman tes ke printer', async () => {
    const fp = await new FakePrinter().start();
    const p = (await addPrinter({ name: 'Kasir', role: 'RECEIPT', port: fp.port, paperWidthMm: 58 })).body.data;
    const job = (await manager.post(`/printers/${p.id}/test`)).body.data;
    await waitFor(async () => (await svc.getJob((await pool.query('SELECT store_id FROM print_jobs WHERE id=$1', [job.id])).rows[0].store_id, job.id)).status === 'SENT');
    expect(fp.text()).toContain('TES CETAK');
    expect(fp.text()).toContain('58 mm');
    await fp.stop();
  });
});

describe('cetak otomatis', () => {
  it('struk tercetak setelah pembayaran tunai terverifikasi, berisi total dan kembalian', async () => {
    const fp = await new FakePrinter().start();
    await addPrinter({ name: 'Kasir', role: 'RECEIPT', port: fp.port });
    const { orderId, total } = await orderReadyToPay();
    expect((await payCash(orderId, total + 5000)).status).toBe(200);
    const [job] = await waitFor(async () => { const j = await jobsFor(orderId); return j.some((x) => x.kind === 'RECEIPT' && x.status === 'SENT') && j; });
    expect(job.isReprint).toBe(false);
    const t = fp.text();
    expect(t).toContain('Resto Etha');
    expect(t).toMatch(/TOTAL\s+Rp90\.000/);
    expect(t).toMatch(/Kembali\s+Rp5\.000/);
    await fp.stop();
  });

  it('tiket dapur tercetak saat kirim ke dapur; item tambahan tercetak sebagai TAMBAHAN #2', async () => {
    const fp = await new FakePrinter().start();
    await addPrinter({ name: 'Dapur', role: 'KITCHEN', stationId: await stationId(), port: fp.port });
    const orderId = randomUUID();
    await kasir.post('/orders', { id: orderId, tableId: await tableId(5) });
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Udang Rebus'), quantity: 1, note: 'tanpa garam' }] });
    await kasir.post(`/orders/${orderId}/send`);
    await waitFor(async () => (await jobsFor(orderId)).filter((j) => j.status === 'SENT').length === 1);
    expect(fp.text()).toContain('PESANAN BARU');
    expect(fp.text()).toContain('1 x Udang Rebus');
    expect(fp.text()).toContain('CATATAN: tanpa garam');
    await kasir.post(`/orders/${orderId}/items`, { items: [{ id: randomUUID(), productId: await productId('Nasi Putih'), quantity: 2 }] });
    await kasir.post(`/orders/${orderId}/send`);
    await waitFor(async () => (await jobsFor(orderId)).filter((j) => j.status === 'SENT').length === 2);
    expect(fp.text()).toContain('TAMBAHAN #2');
    await fp.stop();
  });

  it('event ganda tidak mencetak dua kali (idempoten)', async () => {
    const fp = await new FakePrinter().start();
    await addPrinter({ name: 'Kasir', role: 'RECEIPT', port: fp.port });
    const { orderId, total } = await orderReadyToPay();
    await payCash(orderId, total);
    await waitFor(async () => (await jobsFor(orderId)).some((j) => j.status === 'SENT'));
    const storeId = (await pool.query<{ id: string }>('SELECT id FROM stores LIMIT 1')).rows[0].id;
    const paymentId = (await pool.query<{ id: string }>('SELECT id FROM payments WHERE order_id=$1', [orderId])).rows[0].id;
    await svc.enqueueReceipt(storeId, orderId, paymentId);
    await svc.enqueueReceipt(storeId, orderId, paymentId);
    expect((await jobsFor(orderId)).filter((j) => j.kind === 'RECEIPT')).toHaveLength(1);
    await fp.stop();
  });
});

describe('printer bermasalah tidak menggagalkan transaksi', () => {
  it('printer mati: pembayaran tetap sukses, job tertunda dengan error; setelah pulih terkirim', async () => {
    const fp = await new FakePrinter().start();
    const port = fp.port;
    await fp.stop(); // port tidak lagi mendengarkan
    await addPrinter({ name: 'Kasir', role: 'RECEIPT', port });
    const { orderId, total } = await orderReadyToPay();
    const pay = await payCash(orderId, total);
    expect(pay.status).toBe(200);
    expect((await kasir.get(`/orders/${orderId}`)).body.data.status).toBe('PAID');
    const failed = await waitFor(async () => { const j = (await jobsFor(orderId))[0]; return j && j.attempts >= 1 && !!j.lastError ? j : false; });
    expect(failed.status).toBe('PENDING');
    expect(failed.lastError).toMatch(/ECONNREFUSED|Printer/);
    // printer pulih di port yang sama; majukan jadwal retry lalu proses
    const fp2 = await new FakePrinter().start(port);
    for (let i = 0; i < 20 && (await jobsFor(orderId))[0]?.status !== 'SENT'; i++) {
      await new Promise((r) => setTimeout(r, 60));
      await pool.query(`UPDATE print_jobs SET next_attempt_at=now() WHERE status='PENDING'`);
      await svc.processPending();
    }
    expect((await jobsFor(orderId))[0].status).toBe('SENT');
    expect(fp2.text()).toMatch(/TOTAL/);
    await fp2.stop();
  });

  it('gagal berulang sampai batas -> FAILED; retry manual (diaudit) mengirim', async () => {
    const dead = await new FakePrinter().start(); const port = dead.port; await dead.stop();
    await addPrinter({ name: 'Kasir', role: 'RECEIPT', port });
    const { orderId, total } = await orderReadyToPay();
    await payCash(orderId, total);
    for (let i = 0; i < 20 && (await jobsFor(orderId))[0]?.status !== 'FAILED'; i++) {
      await new Promise((r) => setTimeout(r, 60)); // beri waktu proses otomatis yang sedang berjalan selesai
      await pool.query(`UPDATE print_jobs SET next_attempt_at=now() WHERE status='PENDING'`);
      await svc.processPending();
    }
    const j = (await jobsFor(orderId))[0];
    expect(j.status).toBe('FAILED');
    expect(j.attempts).toBe(5);
    expect((await kasir.post(`/print-jobs/${j.id}/retry`)).status).toBe(200);
    const fp = await new FakePrinter().start(port);
    for (let i = 0; i < 20 && (await jobsFor(orderId))[0]?.status !== 'SENT'; i++) {
      await new Promise((r) => setTimeout(r, 60));
      await pool.query(`UPDATE print_jobs SET next_attempt_at=now() WHERE status='PENDING'`);
      await svc.processPending();
    }
    expect((await jobsFor(orderId))[0].status).toBe('SENT');
    expect((await kasir.post(`/print-jobs/${j.id}/retry`)).body.error.code).toBe('NOT_FAILED');
    expect((await pool.query(`SELECT 1 FROM audit_logs WHERE action='print.job_retried'`)).rowCount).toBe(1);
    await fp.stop();
  });
});

describe('cetak ulang struk', () => {
  it('butuh alasan, hanya order lunas, bertanda SALINAN, dan diaudit', async () => {
    const fp = await new FakePrinter().start();
    await addPrinter({ name: 'Kasir', role: 'RECEIPT', port: fp.port });
    const { orderId, total } = await orderReadyToPay();
    expect((await kasir.post('/print-jobs/receipt', { orderId, reason: 'pelanggan minta' })).body.error.code).toBe('ORDER_NOT_PAID');
    await payCash(orderId, total);
    await waitFor(async () => (await jobsFor(orderId)).some((j) => j.status === 'SENT'));
    expect((await kasir.post('/print-jobs/receipt', { orderId, reason: 'x' })).status).toBe(400);
    const r = await kasir.post('/print-jobs/receipt', { orderId, reason: 'pelanggan minta salinan' });
    expect(r.status).toBe(200);
    expect(r.body.data.isReprint).toBe(true);
    await waitFor(async () => (await jobsFor(orderId)).filter((j) => j.status === 'SENT').length === 2);
    expect(fp.text()).toContain('SALINAN #1');
    await kasir.post('/print-jobs/receipt', { orderId, reason: 'salinan kedua' });
    await waitFor(async () => (await jobsFor(orderId)).filter((j) => j.status === 'SENT').length === 3);
    expect(fp.text()).toContain('SALINAN #2');
    const audit = (await pool.query(`SELECT metadata FROM audit_logs WHERE action='print.receipt_reprinted' ORDER BY id`)).rows;
    expect(audit).toHaveLength(2);
    expect(audit[0].metadata.reason).toBe('pelanggan minta salinan');
    await fp.stop();
  });
  it('tanpa printer struk aktif: 409 NO_PRINTER, dapur tanpa printer tidak membuat job', async () => {
    const { orderId, total } = await orderReadyToPay();
    await payCash(orderId, total);
    expect((await kasir.post('/print-jobs/receipt', { orderId, reason: 'coba cetak' })).body.error.code).toBe('NO_PRINTER');
    expect(await jobsFor(orderId)).toHaveLength(0);
  });
});

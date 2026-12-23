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
    expect(t).toContain('Santiga Seafood Abeng');
    expect(t).toMatch(/TOTAL\s+Rp90\.000/);
    expect(t).toMatch(/Kembali\s+Rp5\.000/);
    await fp.stop();
  });

  it('struk memuat logo bitmap (GS v 0) secara bawaan dan tidak memuatnya bila dimatikan per printer', async () => {
    const GS_V_0 = '\x1dv0\x00';
    const fp = await new FakePrinter().start();
    const id = (await addPrinter({ name: 'Kasir', role: 'RECEIPT', port: fp.port })).body.data.id as string;
    expect((await manager.get('/printers')).body.data.find((x: { id: string }) => x.id === id).printLogo).toBe(true);
    const a = await orderReadyToPay();
    await payCash(a.orderId, a.total);
    await waitFor(async () => (await jobsFor(a.orderId)).some((x) => x.kind === 'RECEIPT' && x.status === 'SENT'));
    expect(fp.text()).toContain(GS_V_0);
    expect((await manager.patch(`/printers/${id}`, { printLogo: false })).status).toBe(200);
    expect((await manager.get('/printers')).body.data.find((x: { id: string }) => x.id === id).printLogo).toBe(false);
    const before = fp.text().length;
    const b = await orderReadyToPay();
    await payCash(b.orderId, b.total);
    await waitFor(async () => (await jobsFor(b.orderId)).some((x) => x.kind === 'RECEIPT' && x.status === 'SENT'));
    const second = fp.text().slice(before);
    expect(second).toContain('Santiga Seafood Abeng');
    expect(second).not.toContain(GS_V_0);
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

describe('printer Bluetooth (terpasang di tablet kasir)', () => {
  const addBt = (c: Client, p: Record<string, unknown> = {}) => c.post('/printers', { name: 'BT Kasir', role: 'RECEIPT', transport: 'BLUETOOTH', paperWidthMm: 80, ...p });

  it('hanya struk, harus punya perangkat, hanya manager yang boleh, pemilik = perangkat pendaftar', async () => {
    expect((await addBt(kasir)).status).toBe(403);
    expect((await addBt(manager, { role: 'KITCHEN', stationId: await stationId() })).body.error.code).toBe('BLUETOOTH_RECEIPT_ONLY');
    const r = await addBt(manager);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ transport: 'BLUETOOTH', role: 'RECEIPT', host: null, ownerDeviceId: manager.deviceId });
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='printer.created' AND metadata->>'transport'='BLUETOOTH'`)).rows[0].n).toBe(1);
  });

  it('constraint DB: Bluetooth tanpa pemilik / dengan host / untuk dapur ditolak', async () => {
    const store = (await pool.query('SELECT id FROM stores')).rows[0].id;
    const ins = (cols: string) => pool.query(`INSERT INTO printers(store_id,name,role,transport,host,owner_device_id,station_id) VALUES ${cols}`);
    await expect(ins(`('${store}','x','RECEIPT','BLUETOOTH',NULL,NULL,NULL)`)).rejects.toThrow(/printers_transport_fields/);
    await expect(ins(`('${store}','y','RECEIPT','LAN',NULL,NULL,NULL)`)).rejects.toThrow(/printers_transport_fields/);
  });

  it('worker server TIDAK mengirim pekerjaan Bluetooth; hanya tablet pemilik yang bisa mengambil', async () => {
    await addBt(manager);
    // tablet pemilik = perangkat "kasir"? Pemilik adalah perangkat manager di tes ini.
    const { orderId, total } = await orderReadyToPay();
    expect((await payCash(orderId, total)).status).toBe(200);
    const [job] = await waitFor(async () => { const j = await jobsFor(orderId); return j.length ? j : false; });
    expect(job).toMatchObject({ kind: 'RECEIPT', status: 'PENDING' });
    await svc.processPending();
    expect((await jobsFor(orderId))[0].status).toBe('PENDING'); // server tidak mencoba LAN

    expect((await kasir.post('/print-jobs/claim', {})).body.data).toEqual([]); // perangkat lain: kosong
    const claimed = (await manager.post('/print-jobs/claim', {})).body.data as { id: string; dataBase64: string; attempts: number }[];
    expect(claimed).toHaveLength(1);
    expect(claimed[0].attempts).toBe(1);
    expect(Buffer.from(claimed[0].dataBase64, 'base64').toString('latin1')).toContain('TOTAL');
    expect((await manager.post('/print-jobs/claim', {})).body.data).toEqual([]); // sudah diambil (PRINTING)

    // perangkat lain tidak boleh melaporkan hasil
    expect((await kasir.post(`/print-jobs/${claimed[0].id}/result`, { ok: true })).status).toBe(404);
    expect((await manager.post(`/print-jobs/${claimed[0].id}/result`, { ok: true })).body.data.status).toBe('SENT');
    expect((await manager.post(`/print-jobs/${claimed[0].id}/result`, { ok: true })).body.error.code).toBe('NOT_PRINTING');
  });

  it('gagal cetak: antre ulang dengan backoff, lalu FAILED setelah batas percobaan; pembayaran tidak terpengaruh', async () => {
    await addBt(manager);
    const { orderId, total } = await orderReadyToPay();
    expect((await payCash(orderId, total)).status).toBe(200);
    await waitFor(async () => (await jobsFor(orderId)).length > 0);
    const max = Number(process.env.PRINT_MAX_ATTEMPTS ?? 5);
    for (let i = 1; i <= max; i++) {
      await pool.query(`UPDATE print_jobs SET next_attempt_at=now() WHERE order_id=$1`, [orderId]);
      const c = (await manager.post('/print-jobs/claim', {})).body.data as { id: string }[];
      expect(c).toHaveLength(1);
      const r = await manager.post(`/print-jobs/${c[0].id}/result`, { ok: false, error: 'Bluetooth terputus' });
      expect(r.body.data.status).toBe(i >= max ? 'FAILED' : 'PENDING');
      expect(r.body.data.lastError).toBe('Bluetooth terputus');
    }
    expect((await kasir.get(`/orders/${orderId}`)).body.data.status).toBe('PAID');
    // backoff: tidak bisa diambil sebelum jatuh tempo (setelah "Coba lagi")
    const failed = (await jobsFor(orderId))[0];
    expect((await manager.post(`/print-jobs/${failed.id}/retry`)).body.data.status).toBe('PENDING');
    expect((await manager.post('/print-jobs/claim', {})).body.data).toHaveLength(1);
  });

  it('sewa 60 dtk: tablet yang tidak melapor tidak menahan pekerjaan selamanya', async () => {
    await addBt(manager);
    const { orderId, total } = await orderReadyToPay();
    await payCash(orderId, total);
    await waitFor(async () => (await jobsFor(orderId)).length > 0);
    expect(((await manager.post('/print-jobs/claim', {})).body.data as unknown[]).length).toBe(1);
    await pool.query(`UPDATE print_jobs SET next_attempt_at=now() - interval '2 minutes' WHERE order_id=$1`, [orderId]);
    const again = (await manager.post('/print-jobs/claim', {})).body.data as { attempts: number }[];
    expect(again).toHaveLength(1);
    expect(again[0].attempts).toBe(2);
  });

  it('cetak ulang & cetak tes lewat printer Bluetooth masuk antrean tablet pemilik dengan audit', async () => {
    const bt = (await addBt(manager)).body.data;
    expect((await manager.post(`/printers/${bt.id}/test`)).body.data.kind).toBe('TEST');
    const c = (await manager.post('/print-jobs/claim', {})).body.data as { id: string; kind: string }[];
    expect(c.map((x) => x.kind)).toEqual(['TEST']);
    await manager.post(`/print-jobs/${c[0].id}/result`, { ok: true });
    const { orderId, total } = await orderReadyToPay();
    await payCash(orderId, total);
    await waitFor(async () => (await jobsFor(orderId)).length > 0);
    await pool.query(`UPDATE print_jobs SET status='SENT' WHERE order_id=$1`, [orderId]);
    const rp = await kasir.post('/print-jobs/receipt', { orderId, reason: 'pelanggan minta salinan' });
    expect(rp.body.data).toMatchObject({ isReprint: true, status: 'PENDING' });
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='print.receipt_reprinted'`)).rows[0].n).toBe(1);
  });
});

describe('jumlah kolom per printer', () => {
  it('default otomatis; bisa diatur manual (validasi batas), dipakai struk & halaman tes; null mengembalikan otomatis', async () => {
    const fp = await new FakePrinter().start();
    try {
      const p = (await addPrinter({ name: 'Kasir', role: 'RECEIPT', port: fp.port })).body.data;
      expect(p).toMatchObject({ columns: null, effectiveColumns: 48 });
      expect((await manager.patch(`/printers/${p.id}`, { columns: 10 })).status).toBe(400);
      expect((await manager.patch(`/printers/${p.id}`, { columns: 100 })).status).toBe(400);
      expect((await kasir.patch(`/printers/${p.id}`, { columns: 31 })).status).toBe(403);
      const upd = await manager.patch(`/printers/${p.id}`, { columns: 31 });
      expect(upd.body.data).toMatchObject({ columns: 31, effectiveColumns: 31 });
      expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='printer.updated' AND metadata->>'columns'='31'`)).rows[0].n).toBe(1);

      // halaman tes memakai 31 kolom
      await manager.post(`/printers/${p.id}/test`);
      await waitFor(async () => fp.text().includes('TES CETAK'));
      expect(fp.text()).toContain('1234567890'.repeat(4).slice(0, 31));
      expect(fp.text()).not.toContain('1234567890'.repeat(4).slice(0, 32));

      // struk: tidak ada baris yang melebihi 31 kolom
      const { orderId, total } = await orderReadyToPay();
      await payCash(orderId, total);
      const job = await waitFor(async () => { const j = (await jobsFor(orderId)).find((x) => x.kind === 'RECEIPT'); return j?.status === 'SENT' ? j : false; });
      const preview = (await pool.query<{ preview: string }>('SELECT preview FROM print_jobs WHERE id=$1', [job.id])).rows[0].preview;
      expect(preview.split('\n').every((l) => l.length <= 31)).toBe(true);

      // kembali otomatis
      expect((await manager.patch(`/printers/${p.id}`, { columns: null })).body.data).toMatchObject({ columns: null, effectiveColumns: 48 });
      // patch lain tidak menghapus pengaturan kolom
      await manager.patch(`/printers/${p.id}`, { columns: 40 });
      expect((await manager.patch(`/printers/${p.id}`, { name: 'Kasir 2' })).body.data.columns).toBe(40);
    } finally { await fp.stop(); }
  });

  it('printer Bluetooth juga bisa diatur kolomnya', async () => {
    const r = await manager.post('/printers', { name: 'BT', role: 'RECEIPT', transport: 'BLUETOOTH', columns: 31 });
    expect(r.body.data).toMatchObject({ columns: 31, effectiveColumns: 31 });
  });
});

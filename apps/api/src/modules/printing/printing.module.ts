import { Body, Controller, Get, HttpCode, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { Socket } from 'node:net';
import { KitchenTicketData, MAX_COLS, MIN_COLS, PaperWidth, ReceiptData, WS_EVENTS, renderKitchenTicket, renderReceipt, renderTestPage } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { loadConfig } from '../../config';
import { DbService, Queryable } from '../../db/db.service';
import { loadOrder } from '../orders/order.queries';

/**
 * Host printer harus alamat IPv4 jaringan lokal. Server tidak boleh dipakai sebagai proxy ke host sembarang (SSRF).
 * Loopback hanya diizinkan di luar production (untuk pengujian dengan printer tiruan).
 */
export function isAllowedPrinterHost(host: string, nodeEnv = loadConfig().nodeEnv): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((x) => x > 255)) return false;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 127) return nodeEnv !== 'production';
  return false;
}

class CreatePrinterDto {
  @IsString() @MinLength(1) @MaxLength(60) name!: string;
  @IsIn(['RECEIPT', 'KITCHEN']) role!: 'RECEIPT' | 'KITCHEN';
  @IsOptional() @IsIn(['LAN', 'BLUETOOTH']) transport?: 'LAN' | 'BLUETOOTH';
  @IsOptional() @IsUUID() stationId?: string;
  @ValidateIf((o: CreatePrinterDto) => (o.transport ?? 'LAN') === 'LAN') @IsString() @Matches(/^\d{1,3}(\.\d{1,3}){3}$/, { message: 'host harus alamat IPv4' }) host?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(65535) port?: number;
  @IsOptional() @Type(() => Number) @IsIn([58, 80]) paperWidthMm?: 58 | 80;
  @IsOptional() @Type(() => Number) @IsInt() @Min(MIN_COLS) @Max(MAX_COLS) columns?: number;
}
class PatchPrinterDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsUUID() stationId?: string;
  @IsOptional() @IsString() @Matches(/^\d{1,3}(\.\d{1,3}){3}$/, { message: 'host harus alamat IPv4' }) host?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(65535) port?: number;
  @IsOptional() @Type(() => Number) @IsIn([58, 80]) paperWidthMm?: 58 | 80;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() printLogo?: boolean;
  /** Angka = atur manual; null = kembali otomatis dari lebar kertas. */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @Type(() => Number) @IsInt() @Min(MIN_COLS) @Max(MAX_COLS) columns?: number | null;
}
class ClaimDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10) limit?: number;
}
class JobResultDto {
  @IsBoolean() ok!: boolean;
  @IsOptional() @IsString() @MaxLength(300) error?: string;
}
class ReprintDto {
  @IsUUID() orderId!: string;
  @IsString() @MinLength(3) @MaxLength(200) reason!: string;
}

const PRINTER_SQL = `SELECT p.id, p.name, p.role, p.transport, p.station_id AS "stationId", p.host, p.port, p.paper_width_mm AS "paperWidthMm", p.columns, p.print_logo AS "printLogo", COALESCE(p.columns, CASE p.paper_width_mm WHEN 58 THEN 32 ELSE 48 END) AS "effectiveColumns", p.is_active AS "isActive",
       p.owner_device_id AS "ownerDeviceId", d.name AS "ownerDeviceName"
  FROM printers p LEFT JOIN devices d ON d.id = p.owner_device_id`;
const JOB_SQL = `SELECT j.id, j.kind, j.status, j.attempts, j.last_error AS "lastError", j.is_reprint AS "isReprint", j.reprint_reason AS "reprintReason",
       j.order_id AS "orderId", j.printer_id AS "printerId", p.name AS "printerName", j.created_at AS "createdAt", j.sent_at AS "sentAt", j.preview
  FROM print_jobs j JOIN printers p ON p.id = j.printer_id`;

/** Kirim byte mentah ke printer (RAW/JetDirect, umumnya port 9100). Berhasil bila semua byte ter-flush ke soket. */
export function sendToPrinter(host: string, port: number, data: Uint8Array, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = new Socket();
    let done = false;
    const finish = (err?: Error) => { if (done) return; done = true; s.destroy(); if (err) reject(err); else resolve(); };
    s.setTimeout(timeoutMs, () => finish(new Error(`Printer ${host}:${port} tidak merespons (timeout)`)));
    s.once('error', (e: NodeJS.ErrnoException) => finish(new Error(`Printer ${host}:${port}: ${e.code ?? e.message}`)));
    s.connect(port, host, () => s.end(Buffer.from(data), () => finish()));
  });
}

const backoffMs = (attempts: number) => Math.min(60_000, 2_000 * 2 ** Math.max(0, attempts - 1));

@Injectable()
export class PrintService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Print');
  private readonly cfg = loadConfig();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway) {}

  onModuleInit() {
    // Cetak otomatis dipicu event yang dikirim SETELAH transaksi bisnis commit; kegagalan cetak tidak bisa membatalkan transaksi.
    this.ws.onEmit((storeId, type, _entityId, payload) => {
      const p = payload as { ticketId?: string; paymentId?: string; orderId?: string };
      if (type === WS_EVENTS.KITCHEN_TICKET_CREATED && p.ticketId) void this.enqueueKitchen(storeId, p.ticketId).catch((e) => this.log.error(`tiket dapur: ${e.message}`));
      if (type === WS_EVENTS.PAYMENT_VERIFIED && p.paymentId && p.orderId) void this.enqueueReceipt(storeId, p.orderId, p.paymentId).catch((e) => this.log.error(`struk: ${e.message}`));
    });
    if (this.cfg.printWorker) {
      void this.recoverStale();
      this.timer = setInterval(() => void this.processPending().catch((e) => this.log.error(e.message)), 3000);
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async fmtTime(q: Queryable, storeId: string, d = new Date()) {
    const tz = (await q.query<{ timezone: string }>('SELECT timezone FROM stores WHERE id=$1', [storeId])).rows[0]?.timezone ?? 'Asia/Jakarta';
    return new Intl.DateTimeFormat('id-ID', { timeZone: tz, dateStyle: 'short', timeStyle: 'short', hour12: false }).format(d);
  }

  private async insertJob(q: Queryable, j: { storeId: string; printerId: string; kind: 'RECEIPT' | 'KITCHEN' | 'TEST'; orderId?: string; ticketId?: string; paymentId?: string;
    bytes: Uint8Array; preview: string; reprintReason?: string; by?: string }) {
    const r = await q.query<{ id: string }>(
      `INSERT INTO print_jobs(store_id, printer_id, kind, order_id, ticket_id, payment_id, content, preview, is_reprint, reprint_reason, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
      [j.storeId, j.printerId, j.kind, j.orderId ?? null, j.ticketId ?? null, j.paymentId ?? null, Buffer.from(j.bytes), j.preview, !!j.reprintReason, j.reprintReason ?? null, j.by ?? null]);
    const id = r.rows[0]?.id ?? null;
    if (id) this.ws.emit(j.storeId, WS_EVENTS.PRINT_JOB_CHANGED, id, { jobId: id, created: true });
    return id;
  }

  async enqueueKitchen(storeId: string, ticketId: string) {
    const t = (await this.db.query<{ order_id: string; station_id: string; batch_no: number; station: string; order_no: string; table_label: string | null }>(
      `SELECT k.order_id, k.station_id, k.batch_no, s.name AS station, o.order_no, dt.table_label
         FROM kitchen_tickets k JOIN kitchen_stations s ON s.id=k.station_id JOIN orders o ON o.id=k.order_id LEFT JOIN dining_tables dt ON dt.id=o.table_id
        WHERE k.id=$1 AND k.store_id=$2`, [ticketId, storeId])).rows[0];
    if (!t) return;
    const printers = (await this.db.query<{ id: string; paper_width_mm: PaperWidth; columns: number | null }>(
      `SELECT id, paper_width_mm, columns FROM printers WHERE store_id=$1 AND role='KITCHEN' AND is_active AND station_id=$2`, [storeId, t.station_id])).rows;
    if (!printers.length) return; // KDS tetap jalur utama; printer dapur opsional
    const items = (await this.db.query<{ name: string; quantity: number; note: string | null; modifiers: string[] }>(
      `SELECT i.product_name AS name, i.quantity, i.note,
              COALESCE((SELECT json_agg(m.name ORDER BY m.name) FROM order_item_modifiers m WHERE m.order_item_id=i.id), '[]'::json) AS modifiers
         FROM kitchen_ticket_items ki JOIN order_items i ON i.id=ki.order_item_id WHERE ki.ticket_id=$1 ORDER BY i.created_at, i.id`, [ticketId])).rows;
    const data: KitchenTicketData = { stationName: t.station, orderNo: t.order_no, tableLabel: t.table_label ? `Meja ${t.table_label}` : 'Takeaway', batchNo: t.batch_no, printedAt: await this.fmtTime(this.db, storeId), items };
    for (const p of printers) {
      const doc = renderKitchenTicket(data, p.paper_width_mm, p.columns);
      await this.insertJob(this.db, { storeId, printerId: p.id, kind: 'KITCHEN', orderId: t.order_id, ticketId, bytes: doc.toBytes(), preview: doc.plainText() });
    }
    void this.processPending().catch(() => undefined);
  }

  private async receiptData(storeId: string, orderId: string, paymentId: string | null, copyNo?: number): Promise<ReceiptData> {
    const o = (await loadOrder(this.db, storeId, orderId)) as (Record<string, any> & { items: any[]; payments: any[] }) | null; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!o) throw notFound('Order');
    const pay = (o.payments as { id: string; method: 'CASH' | 'QRIS_STATIC'; status: string; tenderedAmount: number | null; changeAmount: number | null; reference: string | null }[])
      .find((p) => p.status === 'VERIFIED' && (!paymentId || p.id === paymentId));
    if (!pay) throw conflict('NO_PAYMENT', 'Order belum memiliki pembayaran terverifikasi');
    const names = (await this.db.query<{ store: string; cashier: string | null }>(
      `SELECT s.name AS store, (SELECT u.full_name FROM payments p JOIN users u ON u.id=COALESCE(p.verified_by,p.created_by) WHERE p.id=$2) AS cashier FROM stores s WHERE s.id=$1`, [storeId, pay.id])).rows[0];
    return {
      storeName: names.store, orderNo: o.orderNo, tableLabel: o.tableLabel ? `Meja ${o.tableLabel}` : 'Takeaway', printedAt: await this.fmtTime(this.db, storeId), cashier: names.cashier ?? '-',
      items: (o.items as { name: string; quantity: number; unitPrice: number; lineTotal: number; note: string | null; status: string; modifiers: { name: string }[] }[])
        .filter((i) => i.status !== 'CANCELLED').map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.lineTotal, note: i.note, modifiers: i.modifiers.map((m) => m.name) })),
      subtotal: o.subtotal, discount: o.discount, charges: o.charges ?? [], total: o.total,
      payment: { method: pay.method, tendered: pay.tenderedAmount, change: pay.changeAmount, reference: pay.reference }, refundedAmount: o.refundedAmount, copyNo,
    };
  }

  private async receiptPrinter(storeId: string) {
    return (await this.db.query<{ id: string; paper_width_mm: PaperWidth; columns: number | null; print_logo: boolean }>(
      `SELECT id, paper_width_mm, columns, print_logo FROM printers WHERE store_id=$1 AND role='RECEIPT' AND is_active ORDER BY created_at, id LIMIT 1`, [storeId])).rows[0];
  }

  /** Struk otomatis setelah pembayaran terverifikasi. Tanpa printer struk aktif: tidak ada yang dicetak (struk bisa dicetak ulang nanti). */
  async enqueueReceipt(storeId: string, orderId: string, paymentId: string) {
    const printer = await this.receiptPrinter(storeId);
    if (!printer) return;
    const doc = renderReceipt({ ...(await this.receiptData(storeId, orderId, paymentId)), logo: printer.print_logo }, printer.paper_width_mm, printer.columns);
    await this.insertJob(this.db, { storeId, printerId: printer.id, kind: 'RECEIPT', orderId, paymentId, bytes: doc.toBytes(), preview: doc.plainText() });
    void this.processPending().catch(() => undefined);
  }

  /** Cetak ulang struk: wajib alasan, ditandai SALINAN, dan masuk audit log. */
  async reprintReceipt(a: Actor, dto: ReprintDto) {
    const printer = await this.receiptPrinter(a.storeId);
    if (!printer) throw conflict('NO_PRINTER', 'Belum ada printer struk aktif');
    const st = (await this.db.query<{ status: string }>('SELECT status FROM orders WHERE id=$1 AND store_id=$2', [dto.orderId, a.storeId])).rows[0];
    if (!st) throw notFound('Order');
    if (st.status !== 'PAID') throw conflict('ORDER_NOT_PAID', 'Struk hanya untuk order yang sudah dibayar');
    const copyNo = ((await this.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id=$1 AND kind='RECEIPT' AND is_reprint`, [dto.orderId])).rows[0].n) + 1;
    const doc = renderReceipt({ ...(await this.receiptData(a.storeId, dto.orderId, null, copyNo)), logo: printer.print_logo }, printer.paper_width_mm, printer.columns);
    const id = await this.db.tx(async (c) => {
      const jid = await this.insertJob(c, { storeId: a.storeId, printerId: printer.id, kind: 'RECEIPT', orderId: dto.orderId, bytes: doc.toBytes(), preview: doc.plainText(), reprintReason: dto.reason, by: a.id });
      await this.audit.log(a, a.storeId, 'print.receipt_reprinted', 'order', dto.orderId, { jobId: jid, copyNo, reason: dto.reason }, c);
      return jid;
    });
    void this.processPending().catch(() => undefined);
    return this.getJob(a.storeId, id!);
  }

  async testPrint(a: Actor, printerId: string) {
    const p = (await this.db.query<{ id: string; name: string; paper_width_mm: PaperWidth; columns: number | null; print_logo: boolean }>('SELECT id, name, paper_width_mm, columns, print_logo FROM printers WHERE id=$1 AND store_id=$2', [printerId, a.storeId])).rows[0];
    if (!p) throw notFound('Printer');
    const doc = renderTestPage(p.name, p.paper_width_mm, await this.fmtTime(this.db, a.storeId), p.columns, p.print_logo);
    const id = await this.db.tx(async (c) => {
      const jid = await this.insertJob(c, { storeId: a.storeId, printerId: p.id, kind: 'TEST', bytes: doc.toBytes(), preview: doc.plainText(), reprintReason: 'tes cetak', by: a.id });
      await this.audit.log(a, a.storeId, 'print.test', 'printer', p.id, { jobId: jid }, c);
      return jid;
    });
    void this.processPending().catch(() => undefined);
    return this.getJob(a.storeId, id!);
  }

  async retry(a: Actor, jobId: string) {
    await this.db.tx(async (c) => {
      const j = (await c.query<{ status: string }>('SELECT status FROM print_jobs WHERE id=$1 AND store_id=$2 FOR UPDATE', [jobId, a.storeId])).rows[0];
      if (!j) throw notFound('Pekerjaan cetak');
      if (j.status !== 'FAILED') throw conflict('NOT_FAILED', 'Hanya pekerjaan yang gagal yang bisa dicoba ulang');
      await c.query(`UPDATE print_jobs SET status='PENDING', attempts=0, next_attempt_at=now(), last_error=NULL WHERE id=$1`, [jobId]);
      await this.audit.log(a, a.storeId, 'print.job_retried', 'print_job', jobId, {}, c);
    });
    void this.processPending().catch(() => undefined);
    return this.getJob(a.storeId, jobId);
  }

  async getJob(storeId: string, id: string) {
    const j = (await this.db.query(`${JOB_SQL} WHERE j.id=$1 AND j.store_id=$2`, [id, storeId])).rows[0];
    if (!j) throw notFound('Pekerjaan cetak');
    return j;
  }

  private async markFailed(jobId: string, attempts: number, error: string) {
    const msg = error.slice(0, 300);
    const final = attempts >= this.cfg.printMaxAttempts;
    await this.db.query(
      `UPDATE print_jobs SET status=$2, last_error=$3, next_attempt_at=now() + ($4 || ' milliseconds')::interval WHERE id=$1`,
      [jobId, final ? 'FAILED' : 'PENDING', msg, String(backoffMs(attempts))]);
    this.log.warn(`cetak ${jobId} gagal (percobaan ${attempts}): ${msg}`);
  }

  /**
   * Printer Bluetooth: tablet pemilik mengambil pekerjaan yang jatuh tempo (status -> PRINTING, percobaan +1).
   * Hanya pekerjaan milik printer yang terdaftar pada perangkat pemanggil.
   */
  async claimForDevice(a: Actor, limit = 5) {
    if (!a.deviceId) throw badRequest('DEVICE_REQUIRED', 'Header X-Device-Id diperlukan');
    // Sewa (lease) 60 dtk: tablet yang mati/putus sebelum melapor tidak menahan pekerjaan selamanya.
    await this.db.query(
      `UPDATE print_jobs j SET status = CASE WHEN j.attempts >= $3 THEN 'FAILED' ELSE 'PENDING' END, last_error='Tablet tidak melaporkan hasil cetak'
         FROM printers p WHERE p.id=j.printer_id AND p.owner_device_id=$1 AND j.store_id=$2 AND j.status='PRINTING' AND j.next_attempt_at < now() - interval '60 seconds'`,
      [a.deviceId, a.storeId, this.cfg.printMaxAttempts]);
    const rows = (await this.db.query<{ id: string; kind: string; order_id: string | null; content: Buffer; attempts: number }>(
      `UPDATE print_jobs j SET status='PRINTING', next_attempt_at=now(), attempts=j.attempts+1
        WHERE j.id IN (SELECT pj.id FROM print_jobs pj JOIN printers pp ON pp.id=pj.printer_id
                        WHERE pj.store_id=$1 AND pj.status='PENDING' AND pj.next_attempt_at <= now()
                          AND pp.transport='BLUETOOTH' AND pp.is_active AND pp.owner_device_id=$2
                        ORDER BY pj.created_at LIMIT $3 FOR UPDATE OF pj SKIP LOCKED)
        RETURNING j.id, j.kind, j.order_id, j.content, j.attempts`, [a.storeId, a.deviceId, limit])).rows;
    return rows.map((r) => ({ id: r.id, kind: r.kind, orderId: r.order_id, attempts: r.attempts, dataBase64: r.content.toString('base64') }));
  }

  /** Tablet melaporkan hasil: ok -> SENT; gagal -> antre ulang dengan backoff, lalu FAILED setelah batas percobaan. */
  async reportResult(a: Actor, jobId: string, dto: JobResultDto) {
    const j = (await this.db.query<{ status: string; attempts: number; store_id: string }>(
      `SELECT j.status, j.attempts, j.store_id FROM print_jobs j JOIN printers p ON p.id=j.printer_id
        WHERE j.id=$1 AND j.store_id=$2 AND p.transport='BLUETOOTH' AND p.owner_device_id IS NOT DISTINCT FROM $3`, [jobId, a.storeId, a.deviceId])).rows[0];
    if (!j) throw notFound('Pekerjaan cetak');
    if (j.status !== 'PRINTING') throw conflict('NOT_PRINTING', 'Pekerjaan tidak sedang dalam proses cetak');
    if (dto.ok) await this.db.query(`UPDATE print_jobs SET status='SENT', sent_at=now(), last_error=NULL WHERE id=$1`, [jobId]);
    else await this.markFailed(jobId, j.attempts, dto.error || 'Gagal mencetak lewat Bluetooth');
    this.ws.emit(a.storeId, WS_EVENTS.PRINT_JOB_CHANGED, jobId, { jobId });
    return this.getJob(a.storeId, jobId);
  }

  /** Pekerjaan yang tertahan di PRINTING (proses mati saat mengirim) dikembalikan ke antrean. */
  async recoverStale() {
    await this.db.query(`UPDATE print_jobs SET status='PENDING' WHERE status='PRINTING' AND next_attempt_at < now() - interval '60 seconds'`);
  }

  /** Ambil pekerjaan yang jatuh tempo dan kirim ke printer. Mengembalikan jumlah yang diproses. */
  async processPending(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let n = 0;
    try {
      for (;;) {
        const job = (await this.db.query<{ id: string; store_id: string; content: Buffer; attempts: number; host: string; port: number }>(
          `UPDATE print_jobs j SET status='PRINTING', next_attempt_at=now(), attempts=j.attempts+1
            FROM printers p
           WHERE j.id = (SELECT pj.id FROM print_jobs pj JOIN printers pp ON pp.id=pj.printer_id
                          WHERE pj.status='PENDING' AND pj.next_attempt_at <= now() AND pp.transport='LAN' ORDER BY pj.created_at LIMIT 1 FOR UPDATE OF pj SKIP LOCKED) AND p.id=j.printer_id
           RETURNING j.id, j.store_id, j.content, j.attempts, p.host, p.port`)).rows[0];
        if (!job) break;
        n++;
        try {
          if (!isAllowedPrinterHost(job.host)) throw new Error('Host printer bukan alamat jaringan lokal');
          await sendToPrinter(job.host, job.port, job.content, this.cfg.printTimeoutMs);
          await this.db.query(`UPDATE print_jobs SET status='SENT', sent_at=now(), last_error=NULL WHERE id=$1`, [job.id]);
        } catch (e) {
          await this.markFailed(job.id, job.attempts, (e as Error).message);
        }
        this.ws.emit(job.store_id, WS_EVENTS.PRINT_JOB_CHANGED, job.id, { jobId: job.id });
      }
    } finally {
      this.running = false;
    }
    return n;
  }
}

@Controller()
export class PrintingController {
  constructor(private readonly db: DbService, private readonly svc: PrintService, private readonly audit: AuditService) {}

  @Get('printers') @RequirePermissions('printer.manage')
  async printers(@CurrentActor() a: Actor) {
    return (await this.db.query(`${PRINTER_SQL} WHERE p.store_id=$1 ORDER BY p.name`, [a.storeId])).rows;
  }

  @Get('printers/stations') @RequirePermissions('printer.manage')
  async stations(@CurrentActor() a: Actor) {
    return (await this.db.query('SELECT id, name FROM kitchen_stations WHERE store_id=$1 AND is_active ORDER BY name', [a.storeId])).rows;
  }

  @Post('printers') @HttpCode(200) @RequirePermissions('printer.manage')
  async create(@CurrentActor() a: Actor, @Body() dto: CreatePrinterDto) {
    if ((dto.transport ?? 'LAN') === 'BLUETOOTH') return this.createBluetooth(a, dto);
    if (!dto.host || !isAllowedPrinterHost(dto.host)) throw badRequest('PRINTER_HOST_NOT_ALLOWED', 'Host printer harus alamat IPv4 jaringan lokal (10.x, 172.16-31.x, 192.168.x)');
    if (dto.stationId && dto.role !== 'KITCHEN') throw badRequest('VALIDATION_ERROR', 'Stasiun hanya untuk printer dapur');
    if (dto.role === 'KITCHEN' && !dto.stationId) throw badRequest('STATION_REQUIRED', 'Printer dapur harus dikaitkan ke stasiun dapur');
    return this.db.tx(async (c) => {
      if (dto.stationId && !(await c.query('SELECT 1 FROM kitchen_stations WHERE id=$1 AND store_id=$2', [dto.stationId, a.storeId])).rows[0]) throw notFound('Stasiun dapur');
      let id: string;
      try {
        id = (await c.query<{ id: string }>(
          'INSERT INTO printers(store_id,name,role,station_id,host,port,paper_width_mm,columns) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
          [a.storeId, dto.name.trim(), dto.role, dto.stationId ?? null, dto.host, dto.port ?? 9100, dto.paperWidthMm ?? 80, dto.columns ?? null])).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('PRINTER_NAME_EXISTS', 'Nama printer sudah dipakai');
        throw e;
      }
      await this.audit.log(a, a.storeId, 'printer.created', 'printer', id, { name: dto.name, role: dto.role, host: dto.host, port: dto.port ?? 9100 }, c);
      return (await c.query(`${PRINTER_SQL} WHERE p.id=$1`, [id])).rows[0];
    });
  }

  /** Printer Bluetooth terpasang pada tablet yang sedang dipakai (perangkat pemanggil). Hanya struk. */
  private async createBluetooth(a: Actor, dto: CreatePrinterDto) {
    if (dto.role !== 'RECEIPT') throw badRequest('BLUETOOTH_RECEIPT_ONLY', 'Printer Bluetooth hanya untuk struk kasir');
    if (!a.deviceId) throw badRequest('DEVICE_REQUIRED', 'Printer Bluetooth harus didaftarkan dari tablet yang memasangnya (X-Device-Id)');
    return this.db.tx(async (c) => {
      if (!(await c.query('SELECT 1 FROM devices WHERE id=$1 AND store_id=$2', [a.deviceId, a.storeId])).rows[0]) throw notFound('Perangkat');
      let id: string;
      try {
        id = (await c.query<{ id: string }>(
          `INSERT INTO printers(store_id,name,role,transport,host,port,paper_width_mm,owner_device_id,columns) VALUES ($1,$2,'RECEIPT','BLUETOOTH',NULL,9100,$3,$4,$5) RETURNING id`,
          [a.storeId, dto.name.trim(), dto.paperWidthMm ?? 80, a.deviceId, dto.columns ?? null])).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('PRINTER_NAME_EXISTS', 'Nama printer sudah dipakai');
        throw e;
      }
      await this.audit.log(a, a.storeId, 'printer.created', 'printer', id, { name: dto.name, role: 'RECEIPT', transport: 'BLUETOOTH', ownerDeviceId: a.deviceId }, c);
      return (await c.query(`${PRINTER_SQL} WHERE p.id=$1`, [id])).rows[0];
    });
  }

  @Patch('printers/:id') @RequirePermissions('printer.manage')
  async patch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchPrinterDto) {
    if (dto.host && !isAllowedPrinterHost(dto.host)) throw badRequest('PRINTER_HOST_NOT_ALLOWED', 'Host printer harus alamat IPv4 jaringan lokal (10.x, 172.16-31.x, 192.168.x)');
    return this.db.tx(async (c) => {
      const r = await c.query(
        `UPDATE printers SET name=COALESCE($3,name), station_id=COALESCE($4,station_id), host=CASE WHEN transport='LAN' THEN COALESCE($5,host) ELSE host END,
                port=CASE WHEN transport='LAN' THEN COALESCE($6,port) ELSE port END,
                paper_width_mm=COALESCE($7,paper_width_mm), is_active=COALESCE($8,is_active),
                columns=CASE WHEN $9::boolean THEN $10::integer ELSE columns END, print_logo=COALESCE($11,print_logo), updated_at=now() WHERE id=$1 AND store_id=$2 RETURNING id`,
        [id, a.storeId, dto.name?.trim() ?? null, dto.stationId ?? null, dto.host ?? null, dto.port ?? null, dto.paperWidthMm ?? null, dto.isActive ?? null,
         dto.columns !== undefined, dto.columns ?? null, dto.printLogo ?? null]);
      if (!r.rows[0]) throw notFound('Printer');
      await this.audit.log(a, a.storeId, 'printer.updated', 'printer', id, { ...dto }, c);
      return (await c.query(`${PRINTER_SQL} WHERE p.id=$1`, [id])).rows[0];
    });
  }

  @Post('printers/:id/test') @HttpCode(200) @RequirePermissions('printer.manage')
  test(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.testPrint(a, id); }

  @Get('print-jobs') @RequirePermissions('table.view')
  async jobs(@CurrentActor() a: Actor, @Query('orderId') orderId?: string, @Query('status') status?: string, @Query('limit') limit?: string) {
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    return (await this.db.query(
      `${JOB_SQL} WHERE j.store_id=$1 AND ($2::uuid IS NULL OR j.order_id=$2) AND ($3::text IS NULL OR j.status=$3) ORDER BY j.created_at DESC LIMIT $4`,
      [a.storeId, orderId && /^[0-9a-f-]{36}$/i.test(orderId) ? orderId : null, status ?? null, lim])).rows;
  }

  /** Dipanggil tablet pemilik printer Bluetooth. Izin dasar kasir; dibatasi ke printer milik perangkat pemanggil. */
  @Post('print-jobs/claim') @HttpCode(200) @RequirePermissions('table.view')
  claim(@CurrentActor() a: Actor, @Body() dto: ClaimDto) { return this.svc.claimForDevice(a, dto.limit ?? 5); }

  @Post('print-jobs/:id/result') @HttpCode(200) @RequirePermissions('table.view')
  result(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: JobResultDto) { return this.svc.reportResult(a, id, dto); }

  @Post('print-jobs/receipt') @HttpCode(200) @RequirePermissions('print.reprint')
  reprint(@CurrentActor() a: Actor, @Body() dto: ReprintDto) { return this.svc.reprintReceipt(a, dto); }

  @Post('print-jobs/:id/retry') @HttpCode(200) @RequirePermissions('print.reprint')
  retry(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.retry(a, id); }
}

@Module({ controllers: [PrintingController], providers: [PrintService], exports: [PrintService] })
export class PrintingModule {}

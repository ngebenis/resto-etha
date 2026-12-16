import { Controller, Get, Injectable, Module, Param, Query } from '@nestjs/common';
import { isValidDate } from '../../common/dates';
import { badRequest, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../common/audit.service';
import { renderPdf } from './reports.pdf';
import { renderXlsx } from './reports.xlsx';
import { REPORT_PDF_TYPES, ReportPdfType, buildReportSpec } from './reports.pdf-specs';

/**
 * Definisi KPI (juga di docs/reports.md):
 *  - Order dihitung pada TANGGAL ORDER DIBAYAR (orders.closed_at, zona waktu toko) dan berstatus PAID.
 *  - Kotor = subtotal item (setelah item batal dikeluarkan, sebelum diskon/pajak/service).
 *  - Total = kotor − diskon + service + pajak (angka yang ditagih ke pelanggan).
 *  - Refund dikaitkan ke tanggal penjualan aslinya (orders.refunded_amount), sehingga laporan penjualan dapat direkonsiliasi ke order.
 *  - Bersih = total − refund. Ini BUKAN laba (belum ada HPP/stok terpakai).
 * Semua angka dihitung langsung dari tabel transaksi sumber; tidak ada tabel agregat.
 */
export interface Range { from: string; to: string }

const PO = `
  WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1),
  po AS (SELECT o.*, (o.closed_at AT TIME ZONE s.tz)::date AS d FROM orders o, s
          WHERE o.store_id=$1 AND o.status='PAID' AND (o.closed_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date)`;

@Injectable()
export class ReportsService {
  constructor(private readonly db: DbService) {}

  async today(storeId: string): Promise<string> {
    return (await this.db.query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM stores WHERE id=$1`, [storeId])).rows[0].d;
  }

  async range(storeId: string, from?: string, to?: string, defaultDays = 7): Promise<Range> {
    const today = await this.today(storeId);
    if ((from && !isValidDate(from)) || (to && !isValidDate(to))) throw badRequest('VALIDATION_ERROR', 'Format tanggal harus YYYY-MM-DD');
    const t = to ?? today;
    const f = from ?? (await this.db.query<{ d: string }>(`SELECT ($1::date - ($2::int - 1))::text AS d`, [t, defaultDays])).rows[0].d;
    const days = (await this.db.query<{ n: number }>(`SELECT ($2::date - $1::date) AS n`, [f, t])).rows[0].n;
    if (days < 0) throw badRequest('VALIDATION_ERROR', 'Tanggal awal melebihi tanggal akhir');
    if (days > 365) throw badRequest('RANGE_TOO_LARGE', 'Rentang maksimal 366 hari');
    return { from: f, to: t };
  }

  async sales(storeId: string, r: Range) {
    const rows = (await this.db.query<{ date: string; orders: number; gross: number; discount: number; service: number; tax: number; total: number; refunds: number; net: number }>(
      `${PO} SELECT d::text AS date, count(*)::int AS orders, sum(subtotal) AS gross, sum(discount) AS discount, sum(service_amount) AS service, sum(tax_amount) AS tax,
              sum(total) AS total, sum(refunded_amount) AS refunds, sum(total - refunded_amount) AS net FROM po GROUP BY d ORDER BY d`, [storeId, r.from, r.to])).rows;
    const t = rows.reduce((x, y) => ({ orders: x.orders + y.orders, gross: x.gross + y.gross, discount: x.discount + y.discount, service: x.service + y.service, tax: x.tax + y.tax, total: x.total + y.total, refunds: x.refunds + y.refunds, net: x.net + y.net }),
      { orders: 0, gross: 0, discount: 0, service: 0, tax: 0, total: 0, refunds: 0, net: 0 });
    return { range: r, rows, totals: { ...t, averageTicket: t.orders ? Math.round(t.total / t.orders) : 0 } };
  }

  async products(storeId: string, r: Range, by: 'product' | 'category') {
    const key = by === 'category' ? `COALESCE(pc.name, '(tanpa kategori)')` : `i.product_id::text`;
    const rows = (await this.db.query(
      `${PO}
       SELECT ${key} AS key, ${by === 'category' ? 'NULL::text' : 'max(i.product_name)'} AS name, ${by === 'category' ? `COALESCE(pc.name, '(tanpa kategori)')` : 'max(pc.name)'} AS category,
              sum(i.quantity)::int AS quantity, sum(i.line_total) AS gross,
              COALESCE(sum(r.q),0)::int AS "refundedQuantity", COALESCE(sum(r.v),0) AS "refundedValue", sum(i.line_total) - COALESCE(sum(r.v),0) AS net
         FROM order_items i JOIN po ON po.id=i.order_id LEFT JOIN products p ON p.id=i.product_id LEFT JOIN product_categories pc ON pc.id=p.category_id
         LEFT JOIN LATERAL (SELECT sum(ri.quantity) AS q, sum(ri.quantity) * i.unit_price AS v FROM refund_items ri WHERE ri.order_item_id=i.id) r ON true
        WHERE i.status <> 'CANCELLED' GROUP BY 1, ${by === 'category' ? '3' : 'pc.name'} ORDER BY gross DESC, 1`.replace(/GROUP BY 1, pc\.name/, 'GROUP BY 1'), [storeId, r.from, r.to])).rows as { gross: number; refundedValue: number; quantity: number; net: number }[];
    return { range: r, by, rows, totals: { quantity: rows.reduce((s, x) => s + x.quantity, 0), gross: rows.reduce((s, x) => s + x.gross, 0), refundedValue: rows.reduce((s, x) => s + x.refundedValue, 0), net: rows.reduce((s, x) => s + x.net, 0) } };
  }

  async payments(storeId: string, r: Range) {
    const pay = (await this.db.query<{ method: string; count: number; amount: number }>(
      `${PO} SELECT p.method, count(*)::int AS count, sum(p.amount) AS amount FROM payments p JOIN po ON po.id=p.order_id WHERE p.status='VERIFIED' GROUP BY p.method`, [storeId, r.from, r.to])).rows;
    const ref = (await this.db.query<{ method: string; amount: number }>(
      `${PO} SELECT rf.method, sum(rf.amount) AS amount FROM refunds rf JOIN po ON po.id=rf.order_id GROUP BY rf.method`, [storeId, r.from, r.to])).rows;
    const methods = [...new Set([...pay.map((x) => x.method), ...ref.map((x) => x.method)])].sort();
    const rows = methods.map((m) => {
      const p = pay.find((x) => x.method === m); const f = ref.find((x) => x.method === m);
      const amount = p?.amount ?? 0; const refunds = f?.amount ?? 0;
      return { method: m, count: p?.count ?? 0, amount, refunds, net: amount - refunds };
    });
    const ordersTotal = (await this.db.query<{ t: number }>(`${PO} SELECT COALESCE(sum(total),0) AS t FROM po`, [storeId, r.from, r.to])).rows[0].t;
    const paymentsTotal = rows.reduce((s, x) => s + x.amount, 0);
    return { range: r, rows, totals: { amount: paymentsTotal, refunds: rows.reduce((s, x) => s + x.refunds, 0), net: rows.reduce((s, x) => s + x.net, 0) },
      reconciliation: { ordersTotal, paymentsTotal, difference: ordersTotal - paymentsTotal } };
  }

  async cashiers(storeId: string, r: Range) {
    const rows = (await this.db.query(
      `${PO} SELECT u.id AS "userId", u.full_name AS name, count(*)::int AS orders, COALESCE(sum(p.amount) FILTER (WHERE p.method='CASH'),0) AS cash,
              COALESCE(sum(p.amount) FILTER (WHERE p.method='QRIS_STATIC'),0) AS qris, sum(p.amount) AS total
         FROM payments p JOIN po ON po.id=p.order_id JOIN users u ON u.id=p.created_by WHERE p.status='VERIFIED' GROUP BY u.id, u.full_name ORDER BY total DESC, name`, [storeId, r.from, r.to])).rows;
    return { range: r, rows };
  }

  async voids(storeId: string, r: Range) {
    const base = `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)`;
    const cancelledOrders = (await this.db.query(
      `${base} SELECT o.id, o.order_no AS "orderNo", t.table_number AS "tableNumber", o.closed_at AS "at", ev.payload->>'reason' AS reason, u.full_name AS "byName",
              COALESCE((SELECT sum(i.line_total) FROM order_items i WHERE i.order_id=o.id AND i.status='CANCELLED'),0) AS value
         FROM orders o CROSS JOIN s LEFT JOIN dining_tables t ON t.id=o.table_id
         LEFT JOIN LATERAL (SELECT payload, actor_user_id FROM order_events WHERE order_id=o.id AND event_type='ORDER_CANCELLED' ORDER BY id DESC LIMIT 1) ev ON true LEFT JOIN users u ON u.id=ev.actor_user_id
        WHERE o.store_id=$1 AND o.status='CANCELLED' AND (o.closed_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date ORDER BY o.closed_at`, [storeId, r.from, r.to])).rows;
    const cancelledItems = (await this.db.query(
      `${base} SELECT i.id, o.order_no AS "orderNo", i.product_name AS name, i.quantity, i.line_total AS value, i.cancel_reason AS reason, u.full_name AS "byName", i.cancelled_at AS "at"
         FROM order_items i JOIN orders o ON o.id=i.order_id CROSS JOIN s LEFT JOIN users u ON u.id=i.cancelled_by
        WHERE o.store_id=$1 AND i.status='CANCELLED' AND o.status <> 'CANCELLED' AND (i.cancelled_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date ORDER BY i.cancelled_at`, [storeId, r.from, r.to])).rows;
    const refunds = (await this.db.query(
      `${base} SELECT rf.id, o.order_no AS "orderNo", rf.method, rf.amount, rf.reason, u.full_name AS "byName", rf.created_at AS "at"
         FROM refunds rf JOIN orders o ON o.id=rf.order_id CROSS JOIN s JOIN users u ON u.id=rf.created_by
        WHERE rf.store_id=$1 AND (rf.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date ORDER BY rf.created_at`, [storeId, r.from, r.to])).rows as { amount: number }[];
    return { range: r, cancelledOrders, cancelledItems, refunds,
      totals: { cancelledOrders: cancelledOrders.length, cancelledItems: cancelledItems.length, refunds: refunds.length, refundAmount: refunds.reduce((s, x) => s + x.amount, 0) },
      note: 'Refund pada laporan ini menurut tanggal refund dilakukan; pada laporan penjualan menurut tanggal penjualan asal.' };
  }

  async expenses(storeId: string, r: Range) {
    const rows = (await this.db.query<{ category: string; count: number; amount: number; drawer: number; other: number }>(
      `SELECT c.name AS category, count(*)::int AS count, sum(e.amount) AS amount, COALESCE(sum(e.amount) FILTER (WHERE e.source='CASH_DRAWER'),0) AS drawer,
              COALESCE(sum(e.amount) FILTER (WHERE e.source='OTHER'),0) AS other
         FROM expenses e JOIN expense_categories c ON c.id=e.category_id WHERE e.store_id=$1 AND e.status='APPROVED' AND e.expense_date BETWEEN $2::date AND $3::date GROUP BY c.name ORDER BY amount DESC, c.name`, [storeId, r.from, r.to])).rows;
    const other = (await this.db.query<{ status: string; count: number; amount: number }>(
      `SELECT status, count(*)::int AS count, sum(amount) AS amount FROM expenses WHERE store_id=$1 AND status IN ('PENDING_APPROVAL','VOIDED','REJECTED') AND expense_date BETWEEN $2::date AND $3::date GROUP BY status`, [storeId, r.from, r.to])).rows;
    return { range: r, rows, totals: { count: rows.reduce((s, x) => s + x.count, 0), amount: rows.reduce((s, x) => s + x.amount, 0), drawer: rows.reduce((s, x) => s + x.drawer, 0), other: rows.reduce((s, x) => s + x.other, 0) },
      excluded: other, note: 'Hanya pengeluaran berstatus APPROVED yang dihitung.' };
  }

  /** Upah menurut TANGGAL KERJA (bukan tanggal bayar). Dibayar = item yang terhubung ke pembayaran PAID. Tidak ada lembur. */
  async payroll(storeId: string, r: Range) {
    const rows = (await this.db.query(
      `WITH a AS (SELECT employee_id, count(*)::int days, count(*) FILTER (WHERE day_type='HALF')::int "halfDays", sum(wage) wage, sum(meal_allowance*meal_count) meal, sum(daily_bonus) bonus,
                         sum(wage+meal_allowance*meal_count+daily_bonus) FILTER (WHERE payout_id IS NOT NULL) paid
                    FROM attendance_days WHERE store_id=$1 AND status='ACTIVE' AND work_date BETWEEN $2::date AND $3::date GROUP BY employee_id),
            x AS (SELECT employee_id, sum(amount) FILTER (WHERE kind='WEEKEND') weekend, sum(amount) FILTER (WHERE kind='EXTRA_JOB') extra, count(*)::int items, sum(amount) FILTER (WHERE payout_id IS NOT NULL) paid
                    FROM extra_job_bonuses WHERE store_id=$1 AND status='ACTIVE' AND work_date BETWEEN $2::date AND $3::date GROUP BY employee_id)
       SELECT e.id AS "employeeId", e.full_name AS name, COALESCE(a.days,0) AS days, COALESCE(a."halfDays",0) AS "halfDays", COALESCE(a.wage,0) AS wage, COALESCE(a.meal,0) AS meal,
              COALESCE(a.bonus,0) AS "dailyBonus", COALESCE(x.weekend,0) AS weekend, COALESCE(x.extra,0) AS extra, COALESCE(x.items,0) AS "extraItems",
              COALESCE(a.wage,0)+COALESCE(a.meal,0)+COALESCE(a.bonus,0)+COALESCE(x.weekend,0)+COALESCE(x.extra,0) AS total,
              COALESCE(a.paid,0)+COALESCE(x.paid,0) AS paid,
              COALESCE(a.wage,0)+COALESCE(a.meal,0)+COALESCE(a.bonus,0)+COALESCE(x.weekend,0)+COALESCE(x.extra,0)-COALESCE(a.paid,0)-COALESCE(x.paid,0) AS unpaid
         FROM employees e LEFT JOIN a ON a.employee_id=e.id LEFT JOIN x ON x.employee_id=e.id
        WHERE e.store_id=$1 AND (a.days IS NOT NULL OR x.items IS NOT NULL) ORDER BY e.full_name`, [storeId, r.from, r.to])).rows as Record<string, number>[];
    const sum = (k: string) => rows.reduce((s, x) => s + Number(x[k]), 0);
    const out = (await this.db.query<{ drawer: number; other: number; n: number }>(
      `SELECT COALESCE(sum(amount) FILTER (WHERE source='CASH_DRAWER'),0) AS drawer, COALESCE(sum(amount) FILTER (WHERE source='OTHER'),0) AS other, count(*)::int n
         FROM payroll_payouts WHERE store_id=$1 AND status='PAID' AND paid_date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0];
    return { range: r, rows, totals: { days: sum('days'), halfDays: sum('halfDays'), wage: sum('wage'), meal: sum('meal'), weekend: sum('weekend'), dailyBonus: sum('dailyBonus'), extra: sum('extra'), total: sum('total'), paid: sum('paid'), unpaid: sum('unpaid') },
      payoutsByPaidDate: { count: out.n, fromDrawer: out.drawer, fromOther: out.other },
      note: 'Menurut tanggal kerja. Pembayaran (kas keluar) menurut tanggal bayar tercantum terpisah. Tidak ada uang lembur dan tidak ada kasbon. Setengah hari = upah penuh, uang makan 1x.' };
  }

  async shifts(storeId: string, r: Range) {
    const rows = (await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT cs.id, u.full_name AS "cashierName", cs.opened_at AS "openedAt", cs.closed_at AS "closedAt", cs.opening_cash AS opening,
              COALESCE((SELECT sum(amount) FROM payments WHERE cash_session_id=cs.id AND method='CASH' AND status='VERIFIED'),0) AS "cashSales",
              COALESCE((SELECT sum(amount) FROM refunds WHERE cash_session_id=cs.id AND method='CASH'),0) AS "cashRefunds",
              COALESCE((SELECT sum(amount) FROM expenses WHERE cash_session_id=cs.id AND source='CASH_DRAWER' AND status='APPROVED'),0) AS "cashExpenses",
              COALESCE((SELECT sum(amount) FROM payroll_payouts WHERE cash_session_id=cs.id AND source='CASH_DRAWER' AND status='PAID'),0) AS "cashPayroll",
              cs.expected_cash AS expected, cs.counted_cash AS counted, cs.difference, cs.difference_reason AS "differenceReason"
         FROM cash_sessions cs CROSS JOIN s JOIN users u ON u.id=cs.opened_by
        WHERE cs.store_id=$1 AND cs.status='CLOSED' AND (cs.closed_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date ORDER BY cs.closed_at`, [storeId, r.from, r.to])).rows as { difference: number; expected: number; counted: number }[];
    const open = (await this.db.query(`SELECT count(*)::int n FROM cash_sessions WHERE store_id=$1 AND status='OPEN'`, [storeId])).rows[0].n;
    return { range: r, rows, openShifts: open, totals: { shifts: rows.length, expected: rows.reduce((s, x) => s + x.expected, 0), counted: rows.reduce((s, x) => s + x.counted, 0), difference: rows.reduce((s, x) => s + x.difference, 0) } };
  }

  async purchasing(storeId: string, r: Range) {
    const rows = (await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT sp.name AS supplier, count(*) FILTER (WHERE p.status <> 'CANCELLED')::int AS orders, count(*) FILTER (WHERE p.status = 'CANCELLED')::int AS cancelled,
              COALESCE(sum(t.ordered) FILTER (WHERE p.status <> 'CANCELLED'),0) AS ordered, COALESCE(sum(t.received) FILTER (WHERE p.status <> 'CANCELLED'),0) AS received
         FROM purchase_orders p CROSS JOIN s JOIN suppliers sp ON sp.id=p.supplier_id
         LEFT JOIN LATERAL (SELECT sum(round(i.quantity*i.unit_price)) AS ordered, sum(round(i.received_quantity*i.unit_price)) AS received FROM purchase_order_items i WHERE i.po_id=p.id) t ON true
        WHERE p.store_id=$1 AND (p.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date GROUP BY sp.name ORDER BY ordered DESC, sp.name`, [storeId, r.from, r.to])).rows as { orders: number; ordered: number; received: number }[];
    return { range: r, rows, totals: { orders: rows.reduce((s, x) => s + x.orders, 0), ordered: rows.reduce((s, x) => s + x.ordered, 0), received: rows.reduce((s, x) => s + x.received, 0) },
      note: 'Nilai "diterima" = jumlah diterima × harga PO. Tanggal menurut pembuatan PO.' };
  }

  async inventory(storeId: string, r: Range) {
    const stock = (await this.db.query(
      `SELECT i.name, i.base_unit AS unit, COALESCE(b.quantity,0) AS quantity, i.min_stock AS "minStock", (i.min_stock > 0 AND COALESCE(b.quantity,0) < i.min_stock) AS low
         FROM ingredients i LEFT JOIN inventory_balances b ON b.ingredient_id=i.id WHERE i.store_id=$1 AND i.is_active ORDER BY i.name`, [storeId])).rows;
    const movements = (await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT i.name, i.base_unit AS unit, COALESCE(sum(m.quantity_delta) FILTER (WHERE m.kind='RECEIPT'),0) AS received, COALESCE(-sum(m.quantity_delta) FILTER (WHERE m.kind='WASTE'),0) AS waste,
              COALESCE(sum(m.quantity_delta) FILTER (WHERE m.kind IN ('ADJUSTMENT','OPNAME','OPENING')),0) AS adjustments
         FROM stock_movements m CROSS JOIN s JOIN ingredients i ON i.id=m.ingredient_id
        WHERE m.store_id=$1 AND (m.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date GROUP BY i.name, i.base_unit ORDER BY i.name`, [storeId, r.from, r.to])).rows;
    return { range: r, stock, movements, note: 'Stok adalah posisi saat ini. Penjualan belum mengurangi stok (resep belum ditetapkan); nilai stok belum dihitung (metode valuasi belum diputuskan).' };
  }

  async dashboard(storeId: string, date?: string) {
    const d = date ?? (await this.today(storeId));
    if (!isValidDate(d)) throw badRequest('VALIDATION_ERROR', 'Format tanggal harus YYYY-MM-DD');
    const r = { from: d, to: d };
    const [sales, payments, expenses] = await Promise.all([this.sales(storeId, r), this.payments(storeId, r), this.expenses(storeId, r)]);
    const live = (await this.db.query<{ active: number; occupied: number; tables: number; pending: number; low: number }>(
      `SELECT (SELECT count(*) FROM orders WHERE store_id=$1 AND status IN ('OPEN','WAITING_PAYMENT'))::int AS active,
              (SELECT count(*) FROM dining_tables WHERE store_id=$1 AND status IN ('OCCUPIED','WAITING_PAYMENT'))::int AS occupied,
              (SELECT count(*) FROM dining_tables WHERE store_id=$1 AND status <> 'DISABLED')::int AS tables,
              (SELECT count(*) FROM expenses WHERE store_id=$1 AND status='PENDING_APPROVAL')::int AS pending,
              (SELECT count(*) FROM ingredients i LEFT JOIN inventory_balances b ON b.ingredient_id=i.id WHERE i.store_id=$1 AND i.is_active AND i.min_stock > 0 AND COALESCE(b.quantity,0) < i.min_stock)::int AS low`, [storeId])).rows[0];
    return {
      date: d, sales: sales.totals, payments: payments.rows, expenses: { total: expenses.totals.amount, count: expenses.totals.count },
      live: { activeOrders: live.active, tablesOccupied: live.occupied, tablesTotal: live.tables, pendingExpenseApprovals: live.pending, lowStockItems: live.low },
      note: 'Penjualan dihitung menurut tanggal order dibayar. Pengeluaran bukan pengurang laba (belum ada HPP).',
    };
  }
}

export type ExportFormat = 'pdf' | 'xlsx';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export interface ExportResult { filename: string; contentType: string; dataBase64: string; bytes: number }

@Controller('reports')
export class ReportsController {
  constructor(private readonly svc: ReportsService, private readonly db: DbService, private readonly audit: AuditService) {}

  /** PDF/Excel dibuat dari data ReportsService yang sama dengan layar laporan. Dikirim sebagai base64 dalam envelope agar klien (token/refresh) tidak berubah. */
  private async pdf(a: Actor, type: ReportPdfType, f?: string, t?: string, by?: string, format: ExportFormat = 'pdf'): Promise<ExportResult> {
    if (by && by !== 'product' && by !== 'category') throw badRequest('VALIDATION_ERROR', 'by harus product atau category');
    const svc = this.svc;
    let data: Record<string, unknown>; let from: string; let to: string;
    if (type === 'dashboard') { const d = await svc.dashboard(a.storeId, t); data = d as unknown as Record<string, unknown>; from = to = d.date; }
    else {
      const r = await svc.range(a.storeId, f, t); from = r.from; to = r.to;
      const byType = by as 'product' | 'category' | undefined;
      data = (type === 'products' ? await svc.products(a.storeId, r, byType ?? 'product') : await (svc[type] as (s: string, r: Range) => Promise<unknown>).call(svc, a.storeId, r)) as Record<string, unknown>;
    }
    const st = (await this.db.query<{ name: string; tz: string; now: string }>(
      `SELECT name, timezone AS tz, to_char(now() AT TIME ZONE timezone, 'DD/MM/YYYY HH24:MI') AS now FROM stores WHERE id=$1`, [a.storeId])).rows[0];
    const spec = buildReportSpec(type, data, { storeName: st.name, tz: st.tz, generatedAt: st.now, generatedBy: a.fullName }, { by: by as 'product' | 'category' | undefined });
    const buf = format === 'xlsx' ? await renderXlsx(spec) : await renderPdf(spec);
    const suffix = from === to ? from : `${from}_${to}`;
    await this.audit.log(a, a.storeId, 'report.exported', 'report', type, { format, from, to, bytes: buf.length });
    return { filename: `laporan-${type}${type === 'products' && by === 'category' ? '-kategori' : ''}-${suffix}.${format}`, contentType: format === 'xlsx' ? XLSX_TYPE : 'application/pdf', dataBase64: buf.toString('base64'), bytes: buf.length };
  }

  @Get('payroll/pdf') @RequirePermissions('hr.view')
  payrollPdf(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.pdf(a, 'payroll', f, t); }
  @Get('payroll/xlsx') @RequirePermissions('hr.view')
  payrollXlsx(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.pdf(a, 'payroll', f, t, undefined, 'xlsx'); }
  @Get(':type/pdf') @RequirePermissions('report.view')
  anyPdf(@CurrentActor() a: Actor, @Param('type') type: string, @Query('from') f?: string, @Query('to') t?: string, @Query('date') date?: string, @Query('by') by?: string) {
    if (!(REPORT_PDF_TYPES as readonly string[]).includes(type) || type === 'payroll') throw notFound('Jenis laporan');
    return this.pdf(a, type as ReportPdfType, f, type === 'dashboard' ? (date ?? t) : t, by);
  }
  @Get(':type/xlsx') @RequirePermissions('report.view')
  anyXlsx(@CurrentActor() a: Actor, @Param('type') type: string, @Query('from') f?: string, @Query('to') t?: string, @Query('date') date?: string, @Query('by') by?: string) {
    if (!(REPORT_PDF_TYPES as readonly string[]).includes(type) || type === 'payroll') throw notFound('Jenis laporan');
    return this.pdf(a, type as ReportPdfType, f, type === 'dashboard' ? (date ?? t) : t, by, 'xlsx');
  }
  private r(a: Actor, from?: string, to?: string) { return this.svc.range(a.storeId, from, to); }

  @Get('dashboard') @RequirePermissions('report.view')
  dashboard(@CurrentActor() a: Actor, @Query('date') date?: string) { return this.svc.dashboard(a.storeId, date); }
  @Get('sales') @RequirePermissions('report.view')
  async sales(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.sales(a.storeId, await this.r(a, f, t)); }
  @Get('products') @RequirePermissions('report.view')
  async products(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string, @Query('by') by?: string) {
    if (by && by !== 'product' && by !== 'category') throw badRequest('VALIDATION_ERROR', 'by harus product atau category');
    return this.svc.products(a.storeId, await this.r(a, f, t), (by as 'product' | 'category') ?? 'product');
  }
  @Get('payments') @RequirePermissions('report.view')
  async payments(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.payments(a.storeId, await this.r(a, f, t)); }
  @Get('cashiers') @RequirePermissions('report.view')
  async cashiers(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.cashiers(a.storeId, await this.r(a, f, t)); }
  @Get('voids') @RequirePermissions('report.view')
  async voids(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.voids(a.storeId, await this.r(a, f, t)); }
  @Get('expenses') @RequirePermissions('report.view')
  async expenses(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.expenses(a.storeId, await this.r(a, f, t)); }
  @Get('payroll') @RequirePermissions('hr.view')
  async payroll(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.payroll(a.storeId, await this.r(a, f, t)); }
  @Get('shifts') @RequirePermissions('report.view')
  async shifts(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.shifts(a.storeId, await this.r(a, f, t)); }
  @Get('purchasing') @RequirePermissions('report.view')
  async purchasing(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.purchasing(a.storeId, await this.r(a, f, t)); }
  @Get('inventory') @RequirePermissions('report.view')
  async inventory(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.inventory(a.storeId, await this.r(a, f, t)); }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}

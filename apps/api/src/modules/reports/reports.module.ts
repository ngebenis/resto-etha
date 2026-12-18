import { Controller, Get, Injectable, Module, Param, Query } from '@nestjs/common';
import { isValidDate } from '../../common/dates';
import { badRequest, forbidden, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions, hasPerm } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../common/audit.service';
import { renderPdf } from './reports.pdf';
import { renderCsv } from './reports.csv';
import { renderXlsx } from './reports.xlsx';
import { QRIS_LAG_DAYS, matchQris } from './qris-match';
import { stockValuation } from '../inventory/stock';
import { REPORT_PDF_TYPES, ReportPdfType, buildPayslipSpec, buildReportSpec } from './reports.pdf-specs';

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
const GROUP_LABEL = { FOOD: '1. Biaya bahan makanan', PETTY_CASH: '2. Biaya kas kecil', OTHER: '3. Biaya lain-lain (input manual)' } as const;
export const CASH_IN_LABEL: Record<string, string> = { ATM_WITHDRAWAL: 'Tarik tunai ATM', OWNER_CAPITAL: 'Modal dari owner', OTHER_IN: 'Lainnya' };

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
      `${base} SELECT o.id, o.order_no AS "orderNo", t.table_number AS "tableNumber", t.table_label AS "tableLabel", o.closed_at AS "at", ev.payload->>'reason' AS reason, u.full_name AS "byName",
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
    const rows = (await this.db.query<{ group: string; category: string; count: number; amount: number; drawer: number; other: number }>(
      `SELECT c.expense_group AS "group", c.name AS category, count(*)::int AS count, sum(e.amount) AS amount, COALESCE(sum(e.amount) FILTER (WHERE e.source='CASH_DRAWER'),0) AS drawer,
              COALESCE(sum(e.amount) FILTER (WHERE e.source='OTHER'),0) AS other
         FROM expenses e JOIN expense_categories c ON c.id=e.category_id WHERE e.store_id=$1 AND e.status='APPROVED' AND e.expense_date BETWEEN $2::date AND $3::date GROUP BY c.expense_group, c.name ORDER BY (c.expense_group='FOOD') DESC, amount DESC, c.name`, [storeId, r.from, r.to])).rows
      .map((x) => ({ ...x, groupLabel: x.group === 'FOOD' ? GROUP_LABEL.FOOD : GROUP_LABEL.PETTY_CASH }));
    const other = (await this.db.query<{ status: string; count: number; amount: number }>(
      `SELECT status, count(*)::int AS count, sum(amount) AS amount FROM expenses WHERE store_id=$1 AND status IN ('PENDING_APPROVAL','VOIDED','REJECTED') AND expense_date BETWEEN $2::date AND $3::date GROUP BY status`, [storeId, r.from, r.to])).rows;
    const nonCash = (await this.db.query(
      `SELECT kind, count(*)::int AS count, COALESCE(sum(quantity),0)::int AS quantity, sum(amount) AS amount FROM non_cash_costs
        WHERE store_id=$1 AND status='POSTED' AND cost_date BETWEEN $2::date AND $3::date GROUP BY kind ORDER BY kind`, [storeId, r.from, r.to])).rows as { kind: string; count: number; quantity: number; amount: number }[];
    // Pembelian supplier (PO tidak dibatalkan; nilai barang yang sudah diterima, sama dengan laporan Pembelian).
    const po = Number((await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT COALESCE(sum(round(i.received_quantity*i.unit_price)),0) AS v FROM purchase_orders p CROSS JOIN s JOIN purchase_order_items i ON i.po_id=p.id
        WHERE p.store_id=$1 AND p.status <> 'CANCELLED' AND (p.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0].v);
    const sumG = (g: string) => rows.filter((x) => x.group === g).reduce((s, x) => s + Number(x.amount), 0);
    const foodCash = sumG('FOOD'); const petty = sumG('PETTY_CASH'); const nonCashTotal = nonCash.reduce((s, x) => s + Number(x.amount), 0);
    const groups = [
      { code: 'FOOD', label: GROUP_LABEL.FOOD, detail: `Pembelian supplier diterima ${po} + belanja tunai ${foodCash}`, amount: po + foodCash },
      { code: 'PETTY_CASH', label: GROUP_LABEL.PETTY_CASH, detail: 'Pengeluaran kategori kas kecil (sumber laci atau lain)', amount: petty },
      { code: 'OTHER', label: GROUP_LABEL.OTHER, detail: 'Input manual tanpa uang keluar (makan karyawan, free charge, bahan terbuang)', amount: nonCashTotal },
    ];
    return { range: r, rows, totals: { count: rows.reduce((s, x) => s + x.count, 0), amount: rows.reduce((s, x) => s + x.amount, 0), drawer: rows.reduce((s, x) => s + x.drawer, 0), other: rows.reduce((s, x) => s + x.other, 0) },
      groups, groupsTotal: groups.reduce((s, x) => s + x.amount, 0), supplierPurchases: po,
      nonCash, nonCashTotal,
      excluded: other, note: 'Total tabel kategori hanya pengeluaran berstatus APPROVED (uang keluar). Ringkasan 3 kelompok memadukan pembelian supplier (nilai barang diterima), pengeluaran kategori, dan biaya tanpa uang keluar; jangan mencatat belanja bahan yang sama dua kali (lewat PO dan lewat pengeluaran tunai). Belum ada penilaian stok awal/akhir, jadi ini bukan HPP.' };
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
              COALESCE((SELECT sum(amount) FROM cash_movements WHERE cash_session_id=cs.id AND status='POSTED'),0) AS "cashIn",
              COALESCE((SELECT sum(amount) FROM consignment_entries WHERE cash_session_id=cs.id AND kind='CASH_PAID' AND status='POSTED'),0) AS "cashConsignment",
              COALESCE((SELECT sum(amount) FROM cash_outs WHERE cash_session_id=cs.id AND status='POSTED'),0) AS "cashOut",
              cs.expected_cash AS expected, cs.counted_cash AS counted, cs.difference, cs.difference_reason AS "differenceReason"
         FROM cash_sessions cs CROSS JOIN s JOIN users u ON u.id=cs.opened_by
        WHERE cs.store_id=$1 AND cs.status='CLOSED' AND (cs.closed_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date ORDER BY cs.closed_at`, [storeId, r.from, r.to])).rows as { difference: number; expected: number; counted: number }[];
    const open = (await this.db.query(`SELECT count(*)::int n FROM cash_sessions WHERE store_id=$1 AND status='OPEN'`, [storeId])).rows[0].n;
    return { range: r, rows, openShifts: open, totals: { shifts: rows.length, expected: rows.reduce((s, x) => s + x.expected, 0), counted: rows.reduce((s, x) => s + x.counted, 0), difference: rows.reduce((s, x) => s + x.difference, 0) } };
  }

  /** Slip gaji satu karyawan menurut TANGGAL KERJA pada periode: rincian harian, bonus, total, status bayar, dan pembayaran pada periode. */
  async payslip(storeId: string, employeeId: string, r: Range) {
    const emp = (await this.db.query<{ full_name: string; position: string | null }>('SELECT full_name, position FROM employees WHERE id=$1 AND store_id=$2', [employeeId, storeId])).rows[0];
    if (!emp) throw notFound('Karyawan');
    const days = (await this.db.query(
      `SELECT work_date::text AS date, day_type AS "dayType", wage::float8 AS wage, (meal_allowance*meal_count)::float8 AS meal, daily_bonus::float8 AS "dailyBonus", COALESCE(daily_bonus_note, note) AS note,
              CASE WHEN payout_id IS NULL THEN 'Belum dibayar' ELSE 'Dibayar' END AS paid
         FROM attendance_days WHERE store_id=$1 AND employee_id=$2 AND status='ACTIVE' AND work_date BETWEEN $3::date AND $4::date ORDER BY work_date`, [storeId, employeeId, r.from, r.to])).rows as { wage: number; meal: number; dailyBonus: number; paid: string; dayType: string }[];
    const extras = (await this.db.query(
      `SELECT work_date::text AS date, kind, description, amount::float8 AS amount, CASE WHEN payout_id IS NULL THEN 'Belum dibayar' ELSE 'Dibayar' END AS paid
         FROM extra_job_bonuses WHERE store_id=$1 AND employee_id=$2 AND status='ACTIVE' AND work_date BETWEEN $3::date AND $4::date ORDER BY work_date, created_at`, [storeId, employeeId, r.from, r.to])).rows as { amount: number; paid: string; kind: string }[];
    const payouts = (await this.db.query(
      `SELECT paid_date::text AS "paidDate", amount::float8 AS amount, source FROM payroll_payouts WHERE store_id=$1 AND employee_id=$2 AND status='PAID' AND paid_date BETWEEN $3::date AND $4::date ORDER BY paid_date, created_at`, [storeId, employeeId, r.from, r.to])).rows as { amount: number; source: string }[];
    const sum = (xs: object[], k: string) => xs.reduce((a, b) => a + Number((b as Record<string, unknown>)[k]), 0);
    const wage = sum(days, 'wage'); const meal = sum(days, 'meal'); const bonus = sum(days, 'dailyBonus');
    const weekend = sum(extras.filter((x) => x.kind === 'WEEKEND'), 'amount'); const extra = sum(extras.filter((x) => x.kind !== 'WEEKEND'), 'amount');
    const total = wage + meal + bonus + weekend + extra;
    const unpaid = sum(days.filter((x) => x.paid !== 'Dibayar'), 'wage') + sum(days.filter((x) => x.paid !== 'Dibayar'), 'meal') + sum(days.filter((x) => x.paid !== 'Dibayar'), 'dailyBonus') + sum(extras.filter((x) => x.paid !== 'Dibayar'), 'amount');
    return { range: r, employee: { name: emp.full_name, position: emp.position }, days, extras, payouts,
      summary: [
        { label: 'Hari kerja', value: days.length, kind: 'int' }, { label: 'Setengah hari (upah penuh)', value: days.filter((x) => x.dayType === 'HALF').length, kind: 'int' },
        { label: 'Upah harian', value: wage, kind: 'money' }, { label: 'Uang makan', value: meal, kind: 'money' }, { label: 'Bonus harian', value: bonus, kind: 'money' },
        { label: 'Bonus Sabtu/Minggu', value: weekend, kind: 'money' }, { label: 'Bonus ekstra', value: extra, kind: 'money' },
        { label: 'TOTAL', value: total, kind: 'money' }, { label: 'Sudah dibayar', value: total - unpaid, kind: 'money' }, { label: 'Belum dibayar', value: unpaid, kind: 'money' },
      ] };
  }

  /** Titipan: saldo utang ke tiap penitip (QRIS diterima - tunai dibayar). Bukan penjualan dan bukan biaya. */
  async consignment(storeId: string, r: Range) {
    const rows = (await this.db.query(
      `SELECT v.name AS vendor,
              COALESCE(sum(e.amount) FILTER (WHERE e.status='POSTED' AND e.kind='QRIS_RECEIVED' AND e.entry_date < $2::date),0)
              - COALESCE(sum(e.amount) FILTER (WHERE e.status='POSTED' AND e.kind='CASH_PAID' AND e.entry_date < $2::date),0) AS opening,
              COALESCE(sum(e.amount) FILTER (WHERE e.status='POSTED' AND e.kind='QRIS_RECEIVED' AND e.entry_date BETWEEN $2::date AND $3::date),0) AS received,
              COALESCE(sum(e.amount) FILTER (WHERE e.status='POSTED' AND e.kind='CASH_PAID' AND e.entry_date BETWEEN $2::date AND $3::date),0) AS paid,
              COALESCE(sum(e.amount) FILTER (WHERE e.status='POSTED' AND e.kind='QRIS_RECEIVED' AND e.entry_date <= $3::date),0)
              - COALESCE(sum(e.amount) FILTER (WHERE e.status='POSTED' AND e.kind='CASH_PAID' AND e.entry_date <= $3::date),0) AS closing
         FROM consignment_vendors v LEFT JOIN consignment_entries e ON e.vendor_id=v.id WHERE v.store_id=$1 GROUP BY v.id ORDER BY v.name`, [storeId, r.from, r.to])).rows as Record<string, number>[];
    const sum = (k: string) => rows.reduce((x, y) => x + Number(y[k]), 0);
    const entries = (await this.db.query(
      `SELECT e.entry_date::text AS date, v.name AS vendor, e.kind, e.amount, e.reference, e.note, u.full_name AS "recordedBy"
         FROM consignment_entries e JOIN consignment_vendors v ON v.id=e.vendor_id JOIN users u ON u.id=e.created_by
        WHERE e.store_id=$1 AND e.status='POSTED' AND e.entry_date BETWEEN $2::date AND $3::date ORDER BY e.entry_date, e.created_at`, [storeId, r.from, r.to])).rows;
    return { range: r, rows, entries, totals: { opening: sum('opening'), received: sum('received'), paid: sum('paid'), closing: sum('closing') },
      note: 'Uang titipan milik penitip: tidak masuk penjualan, pajak, maupun biaya. Saldo = QRIS yang diterima atas nama penitip - tunai yang sudah dibayarkan ke penitip. QRIS titipan ikut dalam uang masuk rekening, lihat pembanding QRIS di laporan Rekening.' };
  }

  /** Rekonsiliasi QRIS per transaksi: pembayaran QRIS POS + titipan vs mutasi bank QRIS_SETTLEMENT (lihat qris-match.ts). */
  async qrismatch(storeId: string, r: Range) {
    const src = (await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT p.id::text, (p.created_at AT TIME ZONE s.tz)::date::text AS date, p.amount::float8 AS amount, p.reference, 'POS'::text AS origin, 'Order ' || o.order_no AS label
         FROM payments p CROSS JOIN s JOIN orders o ON o.id=p.order_id
        WHERE p.store_id=$1 AND p.method='QRIS_STATIC' AND p.status='VERIFIED' AND (p.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT e.id::text, e.entry_date::text, e.amount::float8, e.reference, 'TITIPAN', 'Titipan ' || v.name
         FROM consignment_entries e JOIN consignment_vendors v ON v.id=e.vendor_id
        WHERE e.store_id=$1 AND e.kind='QRIS_RECEIVED' AND e.status='POSTED' AND e.entry_date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows as { id: string; date: string; amount: number; reference: string | null; origin: 'POS' | 'TITIPAN'; label: string }[];
    const banks = (await this.db.query(
      `SELECT e.id::text, e.entry_date::text AS date, e.amount::float8 AS amount, e.reference, a.name || ' · ' || e.description AS description
         FROM bank_entries e JOIN bank_accounts a ON a.id=e.bank_account_id
        WHERE e.store_id=$1 AND e.kind='QRIS_SETTLEMENT' AND e.status='POSTED' AND e.entry_date BETWEEN $2::date AND ($3::date + $4::int)`, [storeId, r.from, r.to, QRIS_LAG_DAYS])).rows as { id: string; date: string; amount: number; reference: string | null; description: string }[];
    const m = matchQris(src, banks);
    const rows: Record<string, unknown>[] = [];
    for (const p of m.pairs) for (const x of p.sources) rows.push({ status: 'Cocok', by: p.by, date: x.date, label: x.label, amount: x.amount, reference: x.reference, bankDate: p.bank.date, bankDescription: p.bank.description });
    for (const x of m.unmatchedSources) rows.push({ status: 'Belum masuk rekening', by: null, date: x.date, label: x.label, amount: x.amount, reference: x.reference, bankDate: null, bankDescription: null });
    const bankOnly = m.unmatchedBank.filter((b) => b.date <= r.to);
    for (const b of bankOnly) rows.push({ status: 'Masuk rekening tanpa pembayaran', by: null, date: null, label: null, amount: b.amount, reference: b.reference, bankDate: b.date, bankDescription: b.description });
    const sum = (xs: { amount: number }[]) => xs.reduce((a, b) => a + Number(b.amount), 0);
    const matchedSrc = m.pairs.flatMap((p) => p.sources);
    return { range: r, rows,
      totals: { matched: matchedSrc.length, matchedAmount: sum(matchedSrc), unmatchedPos: m.unmatchedSources.length, unmatchedPosAmount: sum(m.unmatchedSources), bankOnly: bankOnly.length, bankOnlyAmount: sum(bankOnly) },
      note: `Pencocokan otomatis per transaksi: (1) nomor referensi + nominal sama, (2) nominal sama dan masuk rekening 0-${QRIS_LAG_DAYS} hari setelah pembayaran, (3) satu mutasi = jumlah beberapa pembayaran sehari. Pencocokan memakai nominal; bila bank memotong biaya (MDR) nominal bisa berbeda dan baris tampil "belum masuk rekening". Pembayaran yang belum masuk rekening perlu dicek di aplikasi merchant. Pembayaran pada ${QRIS_LAG_DAYS} hari terakhir periode mungkin belum sempat masuk.` };
  }

  /** Arus kas laci: dari mana uang masuk (omzet tunai, cash-in) dan untuk apa keluar (refund, pengeluaran per kategori, upah), menurut shift yang DITUTUP pada periode. */
  async cashflow(storeId: string, r: Range) {
    const q = (sql: string) => this.db.query(sql, [storeId, r.from, r.to]);
    const SESS = `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1),
      cs AS (SELECT c.* FROM cash_sessions c, s WHERE c.store_id=$1 AND c.status='CLOSED' AND (c.closed_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date)`;
    const one = async (sql: string) => Number(((await q(`${SESS} ${sql}`)).rows[0] as { v: number }).v);
    const opening = await one(`SELECT COALESCE(sum(opening_cash),0) AS v FROM cs`);
    const cashSales = await one(`SELECT COALESCE(sum(p.amount),0) AS v FROM payments p JOIN cs ON cs.id=p.cash_session_id WHERE p.method='CASH' AND p.status='VERIFIED'`);
    const cashInRows = (await q(`${SESS} SELECT m.kind, COALESCE(sum(m.amount),0) AS amount, count(*)::int AS count FROM cash_movements m JOIN cs ON cs.id=m.cash_session_id WHERE m.status='POSTED' GROUP BY m.kind ORDER BY m.kind`)).rows as { kind: string; amount: number; count: number }[];
    const refunds = await one(`SELECT COALESCE(sum(f.amount),0) AS v FROM refunds f JOIN cs ON cs.id=f.cash_session_id WHERE f.method='CASH'`);
    const expRows = (await q(`${SESS} SELECT c.name AS category, COALESCE(sum(e.amount),0) AS amount, count(*)::int AS count FROM expenses e JOIN cs ON cs.id=e.cash_session_id JOIN expense_categories c ON c.id=e.category_id WHERE e.source='CASH_DRAWER' AND e.status='APPROVED' GROUP BY c.name ORDER BY amount DESC, c.name`)).rows as { category: string; amount: number; count: number }[];
    const payroll = await one(`SELECT COALESCE(sum(p.amount),0) AS v FROM payroll_payouts p JOIN cs ON cs.id=p.cash_session_id WHERE p.source='CASH_DRAWER' AND p.status='PAID'`);
    const consign = await one(`SELECT COALESCE(sum(e.amount),0) AS v FROM consignment_entries e JOIN cs ON cs.id=e.cash_session_id WHERE e.kind='CASH_PAID' AND e.status='POSTED'`);
    const outRows = (await q(`${SESS} SELECT o.kind, COALESCE(sum(o.amount),0) AS amount FROM cash_outs o JOIN cs ON cs.id=o.cash_session_id WHERE o.status='POSTED' GROUP BY o.kind ORDER BY o.kind`)).rows as { kind: string; amount: number }[];
    const cashOut = outRows.reduce((x, y) => x + Number(y.amount), 0);
    const counted = await one(`SELECT COALESCE(sum(counted_cash),0) AS v FROM cs`);
    const shifts = await one(`SELECT count(*) AS v FROM cs`);
    const cashIn = cashInRows.reduce((x, y) => x + Number(y.amount), 0);
    const expenses = expRows.reduce((x, y) => x + Number(y.amount), 0);
    const expected = opening + cashSales + cashIn - refunds - expenses - payroll - consign - cashOut;
    const summary = [
      { label: 'Saldo awal laci (semua shift)', amount: opening, group: 'Masuk' },
      { label: 'Omzet tunai', amount: cashSales, group: 'Masuk' },
      ...cashInRows.map((x) => ({ label: `Cash-in: ${CASH_IN_LABEL[x.kind] ?? x.kind}`, amount: Number(x.amount), group: 'Masuk' })),
      { label: 'Refund tunai', amount: refunds, group: 'Keluar' },
      ...expRows.map((x) => ({ label: `Pengeluaran: ${x.category}`, amount: Number(x.amount), group: 'Keluar' })),
      { label: 'Upah dibayar dari laci', amount: payroll, group: 'Keluar' },
      { label: 'Bayar titipan ke penitip (bukan biaya)', amount: consign, group: 'Keluar' },
      ...outRows.map((x) => ({ label: `Uang keluar laci: ${x.kind === 'BANK_DEPOSIT' ? 'Setor ke rekening' : 'Penarikan owner'}`, amount: Number(x.amount), group: 'Keluar' })),
    ];
    const movements = (await q(`${SESS}
      SELECT (m.created_at AT TIME ZONE (SELECT tz FROM s))::date::text AS date, m.kind, m.amount, m.description, m.reference, ba.name AS "bankAccount", u.full_name AS "recordedBy"
        FROM cash_movements m JOIN cs ON cs.id=m.cash_session_id JOIN users u ON u.id=m.created_by LEFT JOIN bank_entries be ON be.id=m.bank_entry_id LEFT JOIN bank_accounts ba ON ba.id=be.bank_account_id
       WHERE m.status='POSTED' ORDER BY m.created_at`)).rows;
    return { range: r, summary, movements, totals: { shifts, opening, cashSales, cashIn, refunds, expenses, payroll, consign, cashOut, expected, counted, difference: counted - expected },
      note: 'Hanya shift yang sudah ditutup pada periode. Saldo seharusnya = awal + omzet tunai + cash-in - refund - pengeluaran laci - upah laci - bayar titipan - setor ke rekening - penarikan owner. Selisih = hitung fisik - seharusnya.' };
  }

  /** Buku rekening: saldo awal periode, mutasi per jenis, saldo akhir, rekonsiliasi terakhir, dan pembanding QRIS POS vs QRIS masuk rekening. */
  async bank(storeId: string, r: Range) {
    const accounts = (await this.db.query<{ id: string; name: string; opening_balance: number; opening_date: string }>(
      `SELECT id, name, opening_balance, opening_date::text FROM bank_accounts WHERE store_id=$1 ORDER BY name`, [storeId])).rows;
    const rows: Record<string, unknown>[] = [];
    for (const a of accounts.filter((x) => x.opening_date <= r.to)) {
      const agg = (await this.db.query<{ before: number; inn: number; out: number; qris: number; atm: number; fee: number }>(
        `SELECT COALESCE(sum(CASE WHEN entry_date < $2::date THEN CASE direction WHEN 'IN' THEN amount ELSE -amount END END),0) AS before,
                COALESCE(sum(CASE WHEN entry_date BETWEEN $2::date AND $3::date AND direction='IN' THEN amount END),0) AS inn,
                COALESCE(sum(CASE WHEN entry_date BETWEEN $2::date AND $3::date AND direction='OUT' THEN amount END),0) AS out,
                COALESCE(sum(CASE WHEN entry_date BETWEEN $2::date AND $3::date AND kind='QRIS_SETTLEMENT' THEN amount END),0) AS qris,
                COALESCE(sum(CASE WHEN entry_date BETWEEN $2::date AND $3::date AND kind='ATM_WITHDRAWAL' THEN amount END),0) AS atm,
                COALESCE(sum(CASE WHEN entry_date BETWEEN $2::date AND $3::date AND kind='BANK_FEE' THEN amount END),0) AS fee
           FROM bank_entries WHERE bank_account_id=$1 AND status='POSTED' AND entry_date <= $3::date`, [a.id, r.from, r.to])).rows[0];
      const recon = (await this.db.query(`SELECT statement_date::text AS date, statement_balance AS "statement", book_balance AS book, difference FROM bank_reconciliations WHERE bank_account_id=$1 AND statement_date <= $2::date ORDER BY statement_date DESC, created_at DESC LIMIT 1`, [a.id, r.to])).rows[0] as { date: string; statement: number; difference: number } | undefined;
      const inn = Number(agg.inn); const out = Number(agg.out);
      const base = Number(a.opening_balance) + Number(agg.before); // saldo awal rekening + mutasi sebelum periode (tidak ada mutasi sebelum tanggal saldo awal)
      rows.push({ account: a.name, opening: base, qris: Number(agg.qris), otherIn: inn - Number(agg.qris), atm: Number(agg.atm), fee: Number(agg.fee), otherOut: out - Number(agg.atm) - Number(agg.fee), closing: base + inn - out,
        lastStatementDate: recon?.date ?? null, lastStatement: recon?.statement ?? null, lastDifference: recon?.difference ?? null });
    }
    const posQris = Number((await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT COALESCE(sum(p.amount),0) AS v FROM payments p, s WHERE p.store_id=$1 AND p.method='QRIS_STATIC' AND p.status='VERIFIED' AND (p.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0].v);
    const consignQris = Number((await this.db.query(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT COALESCE(sum(e.amount),0) AS v FROM consignment_entries e WHERE e.store_id=$1 AND e.kind='QRIS_RECEIVED' AND e.status='POSTED' AND e.entry_date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0].v);
    const qrisBank = rows.reduce((x, y) => x + (y.qris as number), 0);
    const atmTotal = rows.reduce((x, y) => x + (y.atm as number), 0);
    const atmInDrawer = Number((await this.db.query(`WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1) SELECT COALESCE(sum(m.amount),0) AS v FROM cash_movements m, s WHERE m.store_id=$1 AND m.kind='ATM_WITHDRAWAL' AND m.status='POSTED' AND (m.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0].v);
    const depositBank = Number((await this.db.query(`SELECT COALESCE(sum(amount),0) AS v FROM bank_entries WHERE store_id=$1 AND kind='CASH_DEPOSIT' AND status='POSTED' AND entry_date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0].v);
    const depositDrawer = Number((await this.db.query(`WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1) SELECT COALESCE(sum(o.amount),0) AS v FROM cash_outs o, s WHERE o.store_id=$1 AND o.kind='BANK_DEPOSIT' AND o.status='POSTED' AND (o.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date`, [storeId, r.from, r.to])).rows[0].v);
    const sum = (k: string) => rows.reduce((x, y) => x + (y[k] as number), 0);
    return { range: r, rows,
      qrisCheck: [{ label: 'QRIS terverifikasi di POS (menurut tanggal pembayaran)', amount: posQris }, { label: 'QRIS titipan penitip, bukan penjualan (menurut tanggal catatan)', amount: consignQris }, { label: 'QRIS masuk rekening (menurut tanggal mutasi)', amount: qrisBank }, { label: 'Selisih (POS + titipan - rekening)', amount: posQris + consignQris - qrisBank }],
      depositCheck: [{ label: 'Setor tunai dari laci tercatat masuk rekening', amount: depositBank }, { label: 'Setor tunai tercatat keluar laci', amount: depositDrawer }, { label: 'Selisih', amount: depositBank - depositDrawer }],
      atmCheck: [{ label: 'Tarik tunai ATM keluar dari rekening', amount: atmTotal }, { label: 'Tarik tunai ATM tercatat masuk laci', amount: atmInDrawer }, { label: 'Selisih', amount: atmTotal - atmInDrawer }],
      totals: { opening: sum('opening'), qris: sum('qris'), otherIn: sum('otherIn'), atm: sum('atm'), fee: sum('fee'), otherOut: sum('otherOut'), closing: sum('closing') },
      note: 'QRIS masuk rekening biasanya tertunda 1-2 hari dari pembayaran di POS, jadi selisih pada periode pendek wajar. Tarik ATM selalu tercatat bersamaan di rekening dan laci, sehingga selisihnya harus 0. Saldo akhir dihitung dari catatan aplikasi; cocokkan dengan saldo mutasi bank lewat menu Rekonsiliasi.' };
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

  /**
   * HPP bahan dan laba kotor bahan per produk. Penjualan bersih = definisi laporan produk (harga item sebelum diskon order, dikurangi refund).
   * HPP = biaya konsumsi resep yang tercatat saat stok dipotong (snapshot sesuai metode saat itu) dikurangi biaya yang dikembalikan ke stok.
   * Produk tanpa resep terkonfirmasi tidak punya HPP: ditandai "belum lengkap", bukan dihitung nol seolah gratis.
   */
  async cogs(storeId: string, r: Range) {
    const method = (await this.db.query<{ m: string }>('SELECT costing_method AS m FROM stores WHERE id=$1', [storeId])).rows[0].m;
    const rows = (await this.db.query<{ name: string; category: string | null; quantity: number; net: number; cost: number; unknownQuantity: number; noRecipeQuantity: number }>(
      `${PO}
       SELECT i.product_id::text AS key, max(i.product_name) AS name, max(pc.name) AS category, sum(i.quantity)::int AS quantity,
              sum(i.line_total) - COALESCE(sum(rf.v),0) AS net,
              round(COALESCE(sum(c.cost),0)) AS cost, COALESCE(sum(c.unk),0) AS "unknownQuantity",
              COALESCE(sum(i.quantity) FILTER (WHERE COALESCE(c.n,0) = 0 AND NOT EXISTS (SELECT 1 FROM portion_claims pcl WHERE pcl.order_item_id=i.id)),0)::int AS "noRecipeQuantity"
         FROM order_items i JOIN po ON po.id=i.order_id LEFT JOIN products p ON p.id=i.product_id LEFT JOIN product_categories pc ON pc.id=p.category_id
         LEFT JOIN LATERAL (SELECT sum(ri.quantity) * i.unit_price AS v FROM refund_items ri WHERE ri.order_item_id=i.id) rf ON true
         LEFT JOIN LATERAL (SELECT sum(cost_value - returned_cost_value) AS cost, sum(cost_unknown_qty - returned_unknown_qty) AS unk, count(*) AS n FROM item_consumptions WHERE order_item_id=i.id) c ON true
        WHERE i.status <> 'CANCELLED' GROUP BY i.product_id ORDER BY net DESC, 3`, [storeId, r.from, r.to])).rows;
    const out = rows.map((x) => ({ ...x, margin: x.net - x.cost, marginPct: x.net > 0 ? Math.round(((x.net - x.cost) / x.net) * 1000) / 10 : null, complete: Number(x.unknownQuantity) <= 0 && x.noRecipeQuantity === 0 }));
    const losses = (await this.db.query<{ name: string; unit: string; kind: string; quantity: number; value: number; unknownQuantity: number }>(
      `WITH s AS (SELECT timezone AS tz FROM stores WHERE id=$1)
       SELECT i.name, i.base_unit AS unit, m.kind, -sum(m.quantity_delta) AS quantity, round(sum(COALESCE(m.cost_value,0))) AS value, sum(m.cost_unknown_qty) AS "unknownQuantity"
         FROM stock_movements m CROSS JOIN s JOIN ingredients i ON i.id=m.ingredient_id
        WHERE m.store_id=$1 AND m.kind IN ('WASTE','ADJUSTMENT','OPNAME') AND m.quantity_delta < 0 AND (m.created_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date
        GROUP BY i.name, i.base_unit, m.kind ORDER BY value DESC, i.name`, [storeId, r.from, r.to])).rows;
    const sum = (k: 'net' | 'cost') => out.reduce((t, x) => t + Number(x[k]), 0);
    const incomplete = out.filter((x) => !x.complete).length;
    const stock = await stockValuation(this.db, storeId);
    return {
      range: r, method, rows: out, losses, stock,
      totals: { quantity: out.reduce((t, x) => t + x.quantity, 0), net: sum('net'), cost: sum('cost'), margin: sum('net') - sum('cost'), lossValue: losses.reduce((t, x) => t + x.value, 0), productsIncomplete: incomplete },
      note: `Metode valuasi saat ini: ${method === 'FIFO' ? 'FIFO' : 'rata-rata bergerak'}. HPP memakai biaya yang tercatat saat bahan dipotong (pergantian metode tidak mengubah riwayat). Baris "belum lengkap": ada bahan tanpa harga atau produk belum punya resep terkonfirmasi, sehingga HPP-nya kurang dari sebenarnya. Laba kotor bahan = penjualan bersih - HPP bahan; bukan laba bersih (belum mengurangi gaji, sewa, dan biaya operasional). Item yang memakai porsi siap saji tidak punya HPP sendiri (biayanya sudah tercatat pada pesanan asal).`,
    };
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
    return { range: r, stock, movements, note: 'Stok adalah posisi saat ini. Penjualan mengurangi stok hanya untuk produk dengan resep terkonfirmasi; nilai stok ada di laporan HPP & nilai stok.' };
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

export type ExportFormat = 'pdf' | 'xlsx' | 'csv';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export interface ExportResult { filename: string; contentType: string; dataBase64: string; bytes: number }

@Controller('reports')
export class ReportsController {
  constructor(private readonly svc: ReportsService, private readonly db: DbService, private readonly audit: AuditService) {}

  /** PDF/Excel dibuat dari data ReportsService yang sama dengan layar laporan. Dikirim sebagai base64 dalam envelope agar klien (token/refresh) tidak berubah. */
  private async pdf(a: Actor, type: ReportPdfType, f?: string, t?: string, by?: string, format: ExportFormat = 'pdf'): Promise<ExportResult> {
    if (by && by !== 'product' && by !== 'category') throw badRequest('VALIDATION_ERROR', 'by harus product atau category');
    if ((type === 'bank' || type === 'qrismatch') && !hasPerm(a, 'bank.view')) throw forbidden();
    if (type === 'cogs' && !hasPerm(a, 'inventory.view')) throw forbidden();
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
    const buf = format === 'xlsx' ? await renderXlsx(spec) : format === 'csv' ? renderCsv(spec) : await renderPdf(spec);
    const suffix = from === to ? from : `${from}_${to}`;
    await this.audit.log(a, a.storeId, 'report.exported', 'report', type, { format, from, to, bytes: buf.length });
    return { filename: `laporan-${type}${type === 'products' && by === 'category' ? '-kategori' : ''}-${suffix}.${format}`, contentType: format === 'xlsx' ? XLSX_TYPE : format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf', dataBase64: buf.toString('base64'), bytes: buf.length };
  }

  @Get('payroll/slip') @RequirePermissions('hr.view')
  async payslip(@CurrentActor() a: Actor, @Query('employeeId') employeeId?: string, @Query('from') f?: string, @Query('to') t?: string) {
    if (!employeeId || !/^[0-9a-f-]{36}$/i.test(employeeId)) throw badRequest('VALIDATION_ERROR', 'employeeId wajib (UUID)');
    const r = await this.svc.range(a.storeId, f, t);
    const d = await this.svc.payslip(a.storeId, employeeId, r);
    const st = (await this.db.query<{ name: string; tz: string; now: string }>(
      `SELECT name, timezone AS tz, to_char(now() AT TIME ZONE timezone, 'DD/MM/YYYY HH24:MI') AS now FROM stores WHERE id=$1`, [a.storeId])).rows[0];
    const spec = buildPayslipSpec(d, { storeName: st.name, tz: st.tz, generatedAt: st.now, generatedBy: a.fullName });
    const buf = await renderPdf(spec);
    await this.audit.log(a, a.storeId, 'payslip.exported', 'employee', employeeId, { from: r.from, to: r.to, bytes: buf.length });
    const slug = d.employee.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'karyawan';
    return { filename: `slip-gaji-${slug}-${r.from === r.to ? r.from : `${r.from}_${r.to}`}.pdf`, contentType: 'application/pdf', dataBase64: buf.toString('base64'), bytes: buf.length } as ExportResult;
  }
  @Get('payroll/pdf') @RequirePermissions('hr.view')
  payrollPdf(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.pdf(a, 'payroll', f, t); }
  @Get('payroll/xlsx') @RequirePermissions('hr.view')
  payrollXlsx(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.pdf(a, 'payroll', f, t, undefined, 'xlsx'); }
  @Get('payroll/csv') @RequirePermissions('hr.view')
  payrollCsv(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.pdf(a, 'payroll', f, t, undefined, 'csv'); }
  @Get(':type/csv') @RequirePermissions('report.view')
  anyCsv(@CurrentActor() a: Actor, @Param('type') type: string, @Query('from') f?: string, @Query('to') t?: string, @Query('date') date?: string, @Query('by') by?: string) {
    if (!(REPORT_PDF_TYPES as readonly string[]).includes(type) || type === 'payroll') throw notFound('Jenis laporan');
    return this.pdf(a, type as ReportPdfType, f, type === 'dashboard' ? (date ?? t) : t, by, 'csv');
  }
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
  @Get('cashflow') @RequirePermissions('report.view')
  async cashflow(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.cashflow(a.storeId, await this.r(a, f, t)); }
  @Get('bank') @RequirePermissions('report.view', 'bank.view')
  async bank(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.bank(a.storeId, await this.r(a, f, t)); }
  @Get('qrismatch') @RequirePermissions('report.view', 'bank.view')
  async qrismatch(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.qrismatch(a.storeId, await this.r(a, f, t)); }
  @Get('consignment') @RequirePermissions('report.view')
  async consignment(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.consignment(a.storeId, await this.r(a, f, t)); }
  @Get('purchasing') @RequirePermissions('report.view')
  async purchasing(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.purchasing(a.storeId, await this.r(a, f, t)); }
  @Get('cogs') @RequirePermissions('report.view', 'inventory.view')
  async cogs(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.cogs(a.storeId, await this.r(a, f, t)); }
  @Get('inventory') @RequirePermissions('report.view')
  async inventory(@CurrentActor() a: Actor, @Query('from') f?: string, @Query('to') t?: string) { return this.svc.inventory(a.storeId, await this.r(a, f, t)); }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}

import { Queryable } from '../db/db.service';
import { conflict } from './errors';

/** Saldo kas sistem sebuah shift = saldo awal + tunai terverifikasi + uang masuk laci (cash-in) − refund tunai − pengeluaran laci yang disetujui − upah harian yang dibayar dari laci − pembayaran titipan ke penitip − setor ke rekening dan penarikan owner dari laci. QRIS tidak masuk laci. */
export async function cashTotals(q: Queryable, sessionId: string) {
  const r = (await q.query<{ opening: number; sales: number; refunds: number; expenses: number; payroll: number; cashin: number; consign: number; cashout: number }>(
    `SELECT s.opening_cash AS opening,
            COALESCE((SELECT SUM(amount) FROM payments WHERE cash_session_id=s.id AND method='CASH' AND status='VERIFIED'),0)::numeric AS sales,
            COALESCE((SELECT SUM(amount) FROM refunds WHERE cash_session_id=s.id AND method='CASH'),0)::numeric AS refunds,
            COALESCE((SELECT SUM(amount) FROM expenses WHERE cash_session_id=s.id AND source='CASH_DRAWER' AND status='APPROVED'),0)::numeric AS expenses,
            COALESCE((SELECT SUM(amount) FROM payroll_payouts WHERE cash_session_id=s.id AND source='CASH_DRAWER' AND status='PAID'),0)::numeric AS payroll,
            COALESCE((SELECT SUM(amount) FROM cash_movements WHERE cash_session_id=s.id AND status='POSTED'),0)::numeric AS cashin,
            COALESCE((SELECT SUM(amount) FROM consignment_entries WHERE cash_session_id=s.id AND kind='CASH_PAID' AND status='POSTED'),0)::numeric AS consign,
            COALESCE((SELECT SUM(amount) FROM cash_outs WHERE cash_session_id=s.id AND status='POSTED'),0)::numeric AS cashout
       FROM cash_sessions s WHERE s.id=$1`, [sessionId])).rows[0];
  return { opening: r.opening, cashSales: r.sales, cashRefunds: r.refunds, cashExpenses: r.expenses, cashPayroll: r.payroll, cashIn: r.cashin, cashConsignment: r.consign, cashOut: r.cashout, expected: r.opening + r.sales + r.cashin - r.refunds - r.expenses - r.payroll - r.consign - r.cashout };
}

/** Kunci shift, lalu pastikan pengeluaran uang laci (pengeluaran/upah) tidak membuat saldo kas sistem negatif. */
export async function assertDrawerCash(c: Queryable, sessionId: string, amount: number) {
  const s = (await c.query<{ status: string }>('SELECT status FROM cash_sessions WHERE id=$1 FOR UPDATE', [sessionId])).rows[0];
  if (!s || s.status !== 'OPEN') throw conflict('SHIFT_CLOSED', 'Shift terkait sudah ditutup; transaksi laci tidak bisa diubah lagi');
  const { expected } = await cashTotals(c, sessionId);
  if (expected - amount < 0) throw conflict('INSUFFICIENT_CASH', `Kas laci tidak cukup (saldo sistem ${expected}, dibutuhkan ${amount})`);
}

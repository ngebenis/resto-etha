import { Queryable } from '../db/db.service';

/** Saldo kas sistem sebuah shift = saldo awal + tunai terverifikasi − refund tunai − pengeluaran laci yang disetujui. QRIS tidak masuk laci. */
export async function cashTotals(q: Queryable, sessionId: string) {
  const r = (await q.query<{ opening: number; sales: number; refunds: number; expenses: number }>(
    `SELECT s.opening_cash AS opening,
            COALESCE((SELECT SUM(amount) FROM payments WHERE cash_session_id=s.id AND method='CASH' AND status='VERIFIED'),0)::numeric AS sales,
            COALESCE((SELECT SUM(amount) FROM refunds WHERE cash_session_id=s.id AND method='CASH'),0)::numeric AS refunds,
            COALESCE((SELECT SUM(amount) FROM expenses WHERE cash_session_id=s.id AND source='CASH_DRAWER' AND status='APPROVED'),0)::numeric AS expenses
       FROM cash_sessions s WHERE s.id=$1`, [sessionId])).rows[0];
  return { opening: r.opening, cashSales: r.sales, cashRefunds: r.refunds, cashExpenses: r.expenses, expected: r.opening + r.sales - r.refunds - r.expenses };
}

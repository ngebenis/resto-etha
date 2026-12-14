import { Queryable } from '../db/db.service';

/** Saldo kas sistem sebuah shift = saldo awal + tunai terverifikasi − refund tunai. QRIS tidak masuk laci. */
export async function cashTotals(q: Queryable, sessionId: string) {
  const r = (await q.query<{ opening: number; sales: number; refunds: number }>(
    `SELECT s.opening_cash AS opening,
            COALESCE((SELECT SUM(amount) FROM payments WHERE cash_session_id=s.id AND method='CASH' AND status='VERIFIED'),0)::numeric AS sales,
            COALESCE((SELECT SUM(amount) FROM refunds WHERE cash_session_id=s.id AND method='CASH'),0)::numeric AS refunds
       FROM cash_sessions s WHERE s.id=$1`, [sessionId])).rows[0];
  return { opening: r.opening, cashSales: r.sales, cashRefunds: r.refunds, expected: r.opening + r.sales - r.refunds };
}

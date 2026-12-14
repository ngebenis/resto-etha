DROP TABLE IF EXISTS refund_items, refunds;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_refunded_le_total, DROP COLUMN IF EXISTS refunded_amount;

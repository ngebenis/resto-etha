-- Split bill per item & merge bill.
-- Split: item dipindah ke order baru di meja yang sama (split_from_order_id). Beberapa order aktif boleh berbagi satu meja
-- selama bukan order induk (induk tetap satu per meja).
-- Merge: order sumber berstatus MERGED (total 0, bukan penjualan, bukan pembatalan) dan menunjuk order tujuan.
ALTER TABLE orders ADD COLUMN split_from_order_id uuid REFERENCES orders(id);
ALTER TABLE orders ADD COLUMN merged_into_order_id uuid REFERENCES orders(id);
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('OPEN','WAITING_PAYMENT','PAID','CANCELLED','MERGED'));
ALTER TABLE orders ADD CONSTRAINT orders_merged_ref CHECK ((status = 'MERGED') = (merged_into_order_id IS NOT NULL));
DROP INDEX orders_one_active_per_table;
CREATE UNIQUE INDEX orders_one_active_per_table ON orders(table_id) WHERE status IN ('OPEN','WAITING_PAYMENT') AND split_from_order_id IS NULL;
CREATE INDEX orders_split_from_idx ON orders(split_from_order_id) WHERE split_from_order_id IS NOT NULL;
INSERT INTO permissions(code) VALUES ('order.split_merge') ON CONFLICT DO NOTHING;

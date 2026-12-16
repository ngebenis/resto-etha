DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM orders WHERE status = 'MERGED' OR split_from_order_id IS NOT NULL OR merged_into_order_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Tidak bisa rollback 0009: ada order hasil split/merge (data uang tidak boleh hilang diam-diam)';
  END IF;
END $$;
DELETE FROM role_permissions WHERE permission_code = 'order.split_merge';
DELETE FROM permissions WHERE code = 'order.split_merge';
DROP INDEX orders_split_from_idx;
DROP INDEX orders_one_active_per_table;
CREATE UNIQUE INDEX orders_one_active_per_table ON orders(table_id) WHERE status IN ('OPEN','WAITING_PAYMENT');
ALTER TABLE orders DROP CONSTRAINT orders_merged_ref;
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('OPEN','WAITING_PAYMENT','PAID','CANCELLED'));
ALTER TABLE orders DROP COLUMN merged_into_order_id;
ALTER TABLE orders DROP COLUMN split_from_order_id;

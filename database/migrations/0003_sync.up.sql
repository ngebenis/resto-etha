-- Offline-first: log operasi sinkronisasi (idempotensi) + penanda harga offline.
ALTER TABLE order_items ADD COLUMN price_flag text CHECK (price_flag IN ('OFFLINE_PRICE_DIFFERS'));

CREATE TABLE sync_operations (
  operation_id uuid PRIMARY KEY,               -- idempotency key dari outbox perangkat
  store_id uuid NOT NULL REFERENCES stores(id),
  device_id uuid,
  user_id uuid NOT NULL REFERENCES users(id),
  op_type text NOT NULL,
  entity_id uuid NOT NULL,
  created_at_device timestamptz,               -- waktu kejadian menurut perangkat (tidak dipercaya untuk urutan)
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_operations_entity_idx ON sync_operations(entity_id);

-- Harga offline hanya diterima bila pernah sah. Pastikan setiap produk punya baris riwayat untuk harga sekarang.
INSERT INTO product_price_history(product_id, old_price, new_price)
SELECT p.id, NULL, p.price FROM products p
 WHERE NOT EXISTS (SELECT 1 FROM product_price_history h WHERE h.product_id = p.id AND h.new_price = p.price);

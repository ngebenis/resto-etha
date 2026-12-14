-- Refund / koreksi order yang sudah dibayar. Order tetap berstatus PAID; nilai yang dikembalikan
-- dicatat di orders.refunded_amount dan baris refunds (tidak ada penghapusan/pengubahan transaksi lama).
ALTER TABLE orders
  ADD COLUMN refunded_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  ADD CONSTRAINT orders_refunded_le_total CHECK (refunded_amount <= total);

CREATE TABLE refunds (
  id uuid PRIMARY KEY,                         -- dibuat client => idempotent
  store_id uuid NOT NULL REFERENCES stores(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  payment_id uuid NOT NULL REFERENCES payments(id),
  method text NOT NULL CHECK (method IN ('CASH','QRIS_STATIC')),  -- sama dengan metode pembayaran asal
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL CHECK (char_length(btrim(reason)) >= 3),
  reference text,
  cash_session_id uuid REFERENCES cash_sessions(id),
  created_by uuid NOT NULL REFERENCES users(id),
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refunds_qris_reference CHECK (method <> 'QRIS_STATIC' OR (reference IS NOT NULL AND char_length(btrim(reference)) >= 3)),
  CONSTRAINT refunds_cash_session CHECK (method <> 'CASH' OR cash_session_id IS NOT NULL)
);
CREATE INDEX refunds_order_idx ON refunds(order_id);
CREATE INDEX refunds_session_idx ON refunds(cash_session_id);

CREATE TABLE refund_items (
  id bigserial PRIMARY KEY,
  refund_id uuid NOT NULL REFERENCES refunds(id),
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  line_value numeric(14,2) NOT NULL CHECK (line_value >= 0),     -- nilai kotor item (harga satuan snapshot x qty)
  UNIQUE (refund_id, order_item_id)
);
CREATE INDEX refund_items_item_idx ON refund_items(order_item_id);

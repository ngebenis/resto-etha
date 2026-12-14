-- Fase 8: persediaan, supplier, pembelian & penerimaan barang.
-- Sengaja BELUM ada resep/BOM dan pemakaian stok otomatis: kebijakan kapan stok berkurang belum diputuskan owner.

CREATE TABLE inventory_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  UNIQUE (store_id, name)
);

CREATE TABLE ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  category_id uuid REFERENCES inventory_categories(id),
  name text NOT NULL,
  base_unit text NOT NULL REFERENCES units_of_measure(code),   -- semua stok dihitung dalam satuan dasar ini
  min_stock numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name)
);

-- Konversi satuan EKSPLISIT per bahan: 1 unit_code = factor_to_base satuan dasar.
CREATE TABLE ingredient_units (
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  unit_code text NOT NULL REFERENCES units_of_measure(code),
  factor_to_base numeric(14,6) NOT NULL CHECK (factor_to_base > 0),
  PRIMARY KEY (ingredient_id, unit_code)
);

CREATE TABLE inventory_balances (
  ingredient_id uuid PRIMARY KEY REFERENCES ingredients(id),
  store_id uuid NOT NULL REFERENCES stores(id),
  quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Buku besar stok: hanya tambah (append-only). Koreksi = movement baru, bukan ubah/hapus.
CREATE TABLE stock_movements (
  id uuid PRIMARY KEY,                                  -- dibuat client untuk operasi yang bisa terkirim ulang
  store_id uuid NOT NULL REFERENCES stores(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  kind text NOT NULL CHECK (kind IN ('OPENING','RECEIPT','ADJUSTMENT','WASTE','OPNAME')),
  quantity_delta numeric(14,3) NOT NULL CHECK (quantity_delta <> 0),
  balance_after numeric(14,3) NOT NULL CHECK (balance_after >= 0),
  unit_cost numeric(14,4) CHECK (unit_cost IS NULL OR unit_cost >= 0),   -- Rupiah per satuan dasar, hanya untuk RECEIPT
  reason text,
  ref_type text,
  ref_id uuid,
  created_by uuid NOT NULL REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_movements_reason CHECK (kind IN ('OPENING','RECEIPT') OR (reason IS NOT NULL AND length(btrim(reason)) >= 3)),
  CONSTRAINT stock_movements_waste_negative CHECK (kind <> 'WASTE' OR quantity_delta < 0),
  CONSTRAINT stock_movements_receipt_positive CHECK (kind <> 'RECEIPT' OR quantity_delta > 0)
);
CREATE INDEX stock_movements_ingredient_idx ON stock_movements(ingredient_id, created_at DESC);
CREATE INDEX stock_movements_ref_idx ON stock_movements(ref_type, ref_id);

CREATE FUNCTION stock_movements_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'stock_movements bersifat append-only' USING ERRCODE = '23514'; END $$;
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION stock_movements_immutable();

CREATE TABLE stock_opnames (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  note text,
  lines integer NOT NULL CHECK (lines >= 1),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  phone text,
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name)
);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY,                                  -- dibuat client
  store_id uuid NOT NULL REFERENCES stores(id),
  po_no text NOT NULL,
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')),
  note text,
  cancel_reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, po_no),
  CONSTRAINT po_cancel_reason CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
CREATE INDEX purchase_orders_status_idx ON purchase_orders(store_id, status, created_at DESC);

CREATE TABLE purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id uuid NOT NULL REFERENCES purchase_orders(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  unit_code text NOT NULL REFERENCES units_of_measure(code),
  factor_to_base numeric(14,6) NOT NULL CHECK (factor_to_base > 0),   -- snapshot konversi saat PO dibuat
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),               -- dalam unit_code
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),          -- Rupiah per unit_code
  received_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
  UNIQUE (po_id, ingredient_id, unit_code),
  CONSTRAINT poi_received_le_ordered CHECK (received_quantity <= quantity)
);

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY,                                  -- dibuat client => kirim ulang idempotent
  store_id uuid NOT NULL REFERENCES stores(id),
  po_id uuid NOT NULL REFERENCES purchase_orders(id),
  note text,
  received_by uuid NOT NULL REFERENCES users(id),
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE goods_receipt_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES goods_receipts(id),
  po_item_id uuid NOT NULL REFERENCES purchase_order_items(id),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),               -- dalam unit PO
  quantity_base numeric(14,3) NOT NULL CHECK (quantity_base > 0),
  movement_id uuid NOT NULL REFERENCES stock_movements(id)
);

INSERT INTO permissions(code) VALUES ('inventory.view'),('inventory.manage'),('inventory.waste'),('inventory.approve') ON CONFLICT DO NOTHING;

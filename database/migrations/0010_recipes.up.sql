-- Resep/BOM, pemotongan stok saat order dikirim ke dapur, dan porsi siap saji (item matang yang dibatalkan).
-- Resep hanya memotong stok bila statusnya CONFIRMED (dikonfirmasi pemilik/manajer). Takaran TIDAK diisi seed.

ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_kind_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_kind_check
  CHECK (kind IN ('OPENING','RECEIPT','ADJUSTMENT','WASTE','OPNAME','SALE','SALE_RETURN'));
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_sale_negative CHECK (kind <> 'SALE' OR quantity_delta < 0);
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_sale_return_positive CHECK (kind <> 'SALE_RETURN' OR quantity_delta > 0);

ALTER TABLE stores ADD COLUMN ready_portion_hold_minutes integer NOT NULL DEFAULT 30
  CHECK (ready_portion_hold_minutes BETWEEN 0 AND 1440);   -- 0 = porsi matang tidak dipakai ulang

CREATE TABLE recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  product_id uuid NOT NULL UNIQUE REFERENCES products(id),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED')),
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recipes_confirmed_meta CHECK (status = 'DRAFT' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
);
CREATE TABLE recipe_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  unit_code text NOT NULL REFERENCES units_of_measure(code),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),             -- dalam unit_code, per 1 porsi menu
  factor_to_base numeric(14,6) NOT NULL CHECK (factor_to_base > 0), -- snapshot konversi
  base_quantity numeric(14,3) NOT NULL CHECK (base_quantity > 0),   -- per 1 porsi, satuan dasar bahan
  UNIQUE (recipe_id, ingredient_id)
);

-- Konsumsi aktual per item order (snapshot saat dikirim) agar perubahan resep tidak mengubah histori.
CREATE TABLE item_consumptions (
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  required numeric(14,3) NOT NULL CHECK (required > 0),
  deducted numeric(14,3) NOT NULL CHECK (deducted >= 0),   -- bisa < required bila stok tidak cukup (penjualan tidak diblokir)
  returned numeric(14,3) NOT NULL DEFAULT 0 CHECK (returned >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_item_id, ingredient_id),
  CONSTRAINT item_consumptions_bounds CHECK (deducted <= required AND returned <= deducted)
);

CREATE TABLE ready_portions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  product_id uuid NOT NULL REFERENCES products(id),
  source_order_item_id uuid NOT NULL UNIQUE REFERENCES order_items(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  remaining integer NOT NULL CHECK (remaining >= 0),
  ready_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD','USED','EXPIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ready_portions_remaining CHECK (remaining <= quantity)
);
CREATE INDEX ready_portions_held_idx ON ready_portions(store_id, product_id, expires_at) WHERE status = 'HELD';

CREATE TABLE portion_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portion_id uuid NOT NULL REFERENCES ready_portions(id),
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  claimed_by uuid NOT NULL REFERENCES users(id),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);
CREATE INDEX portion_claims_item_idx ON portion_claims(order_item_id);

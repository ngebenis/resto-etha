-- Valuasi stok / HPP. Metode bisa dipilih: AVERAGE (rata-rata bergerak, bawaan) atau FIFO.
-- Dua data selalu dipelihara supaya metode dapat diganti tanpa menghitung ulang riwayat:
--   * avg_cost per bahan (rata-rata bergerak dari stok yang harganya diketahui)
--   * lapisan harga (stock_cost_layers) per penerimaan/penambahan stok; keluaran selalu menghabiskan lapisan terlama dulu
-- Stok tanpa harga (mis. stok awal opname tanpa harga) tidak dihitung nol: lapisannya unit_cost NULL dan ditandai "belum diisi".

ALTER TABLE stores
  ADD COLUMN costing_method text NOT NULL DEFAULT 'AVERAGE' CHECK (costing_method IN ('AVERAGE','FIFO')),
  ADD COLUMN costing_changed_at timestamptz;

ALTER TABLE inventory_balances
  ADD COLUMN avg_cost numeric(14,4) CHECK (avg_cost IS NULL OR avg_cost >= 0);   -- Rp per satuan dasar; NULL = belum ada harga yang diketahui

CREATE TABLE stock_cost_layers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  movement_id uuid REFERENCES stock_movements(id),          -- NULL hanya untuk lapisan saldo-awal hasil migrasi
  received_at timestamptz NOT NULL DEFAULT now(),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  remaining numeric(14,3) NOT NULL CHECK (remaining >= 0),
  unit_cost numeric(14,4) CHECK (unit_cost IS NULL OR unit_cost >= 0),   -- NULL = harga belum diisi
  CONSTRAINT stock_cost_layers_remaining CHECK (remaining <= quantity)
);
CREATE INDEX stock_cost_layers_fifo_idx ON stock_cost_layers(ingredient_id, received_at, id) WHERE remaining > 0;

-- Snapshot biaya tiap pergerakan (tabel stock_movements append-only; kolom diisi saat INSERT).
ALTER TABLE stock_movements
  ADD COLUMN cost_method text CHECK (cost_method IS NULL OR cost_method IN ('AVERAGE','FIFO')),
  ADD COLUMN cost_value numeric(18,4) CHECK (cost_value IS NULL OR cost_value >= 0),   -- nilai bagian yang harganya diketahui (selalu positif)
  ADD COLUMN cost_unknown_qty numeric(14,3) NOT NULL DEFAULT 0 CHECK (cost_unknown_qty >= 0);   -- bagian tanpa harga

-- Biaya konsumsi resep per item pesanan (untuk HPP dan pengembalian dengan biaya yang sama).
ALTER TABLE item_consumptions
  ADD COLUMN cost_value numeric(18,4) NOT NULL DEFAULT 0 CHECK (cost_value >= 0),
  ADD COLUMN cost_unknown_qty numeric(14,3) NOT NULL DEFAULT 0 CHECK (cost_unknown_qty >= 0),
  ADD COLUMN returned_cost_value numeric(18,4) NOT NULL DEFAULT 0 CHECK (returned_cost_value >= 0),
  ADD COLUMN returned_unknown_qty numeric(14,3) NOT NULL DEFAULT 0 CHECK (returned_unknown_qty >= 0);

-- Saldo yang sudah ada dianggap satu lapisan tanpa harga (tidak ada harga yang dapat dipastikan dari riwayat lama).
INSERT INTO stock_cost_layers(store_id, ingredient_id, movement_id, quantity, remaining, unit_cost)
SELECT store_id, ingredient_id, NULL, quantity, quantity, NULL FROM inventory_balances WHERE quantity > 0;

INSERT INTO permissions(code) VALUES ('inventory.costing') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, 'inventory.costing' FROM roles r WHERE r.code = 'OWNER' ON CONFLICT DO NOTHING;   -- hanya owner; role lain dapat diberi lewat Role & izin

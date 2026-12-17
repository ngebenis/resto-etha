-- Modifier yang memengaruhi pemakaian bahan. FITUR NONAKTIF secara bawaan (stores.modifier_stock_enabled = false):
-- aturan boleh disiapkan, tetapi stok tidak berubah sampai owner mengaktifkannya.
ALTER TABLE stores ADD COLUMN modifier_stock_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE modifier_stock_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  modifier_id uuid NOT NULL REFERENCES modifiers(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  effect text NOT NULL CHECK (effect IN ('ADD','SUBTRACT')),        -- tambah / kurangi pemakaian bahan resep dasar
  unit_code text NOT NULL REFERENCES units_of_measure(code),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),             -- per 1 porsi menu
  factor_to_base numeric(14,6) NOT NULL CHECK (factor_to_base > 0),
  base_quantity numeric(14,3) NOT NULL CHECK (base_quantity > 0),
  UNIQUE (modifier_id, ingredient_id)
);
CREATE INDEX modifier_stock_items_modifier_idx ON modifier_stock_items(modifier_id);

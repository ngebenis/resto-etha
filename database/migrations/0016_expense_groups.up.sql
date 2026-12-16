-- Pengelompokan kategori pengeluaran: FOOD = biaya bahan makanan, PETTY_CASH = biaya kas kecil.
-- (Biaya lain-lain = non_cash_costs, tidak memakai kategori.)
ALTER TABLE expense_categories ADD COLUMN expense_group text NOT NULL DEFAULT 'PETTY_CASH' CHECK (expense_group IN ('FOOD','PETTY_CASH'));

-- Kategori baru permintaan owner: es batu dan arang dipisah, serta belanja bahan makanan tunai.
INSERT INTO expense_categories(store_id, name, is_sample, expense_group)
SELECT s.id, v.name, false, v.grp FROM stores s CROSS JOIN (VALUES
  ('Belanja bahan makanan (tunai)', 'FOOD'), ('Es batu', 'PETTY_CASH'), ('Arang', 'PETTY_CASH')) AS v(name, grp)
ON CONFLICT (store_id, name) DO NOTHING;

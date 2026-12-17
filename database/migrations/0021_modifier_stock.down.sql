DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM modifier_stock_items) OR EXISTS (SELECT 1 FROM stores WHERE modifier_stock_enabled) THEN
    RAISE EXCEPTION 'Tidak bisa rollback 0021: sudah ada aturan stok modifier atau fitur sedang aktif';
  END IF;
END $$;
DROP TABLE modifier_stock_items;
ALTER TABLE stores DROP COLUMN modifier_stock_enabled;

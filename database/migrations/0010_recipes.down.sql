DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM stock_movements WHERE kind IN ('SALE','SALE_RETURN')) OR EXISTS (SELECT 1 FROM item_consumptions) OR EXISTS (SELECT 1 FROM ready_portions) THEN
    RAISE EXCEPTION 'Tidak bisa rollback 0010: ada pergerakan stok penjualan/porsi siap saji (data stok tidak boleh hilang diam-diam)';
  END IF;
END $$;
DROP TABLE portion_claims;
DROP TABLE ready_portions;
DROP TABLE item_consumptions;
DROP TABLE recipe_items;
DROP TABLE recipes;
ALTER TABLE stores DROP COLUMN ready_portion_hold_minutes;
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_sale_return_positive;
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_sale_negative;
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_kind_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_kind_check CHECK (kind IN ('OPENING','RECEIPT','ADJUSTMENT','WASTE','OPNAME'));

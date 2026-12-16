DELETE FROM expense_categories c WHERE c.name IN ('Belanja bahan makanan (tunai)', 'Es batu', 'Arang')
  AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.category_id=c.id);
ALTER TABLE expense_categories DROP COLUMN expense_group;

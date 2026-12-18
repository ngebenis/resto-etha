-- Label tampil meja (mis. "2A", "2B", "1T"). table_number tetap angka unik sebagai kunci urutan; label yang dilihat pengguna.
ALTER TABLE dining_tables ADD COLUMN table_label text;
UPDATE dining_tables SET table_label = table_number::text;
ALTER TABLE dining_tables
  ALTER COLUMN table_label SET NOT NULL,
  ADD CONSTRAINT dining_tables_label_not_blank CHECK (length(btrim(table_label)) BETWEEN 1 AND 12),
  ADD CONSTRAINT dining_tables_store_label_key UNIQUE (store_id, table_label);

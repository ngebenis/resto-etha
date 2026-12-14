DROP TABLE IF EXISTS sync_operations;
ALTER TABLE order_items DROP COLUMN IF EXISTS price_flag;
-- Baris riwayat harga hasil backfill sengaja dibiarkan (riwayat tidak dihapus).

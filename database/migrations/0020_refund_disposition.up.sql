-- Nasib bahan/porsi untuk item yang di-refund setelah bayar (pilihan kasir, divalidasi terhadap status dapur):
-- RESTOCK = bahan kembali ke stok (item belum diolah); READY_PORTION = porsi matang ditawarkan ke pesanan berikutnya;
-- WASTE = terbuang (stok sudah terpotong sejak dikirim ke dapur, tidak ada gerakan stok baru); NONE = tidak ada efek (mis. data lama).
ALTER TABLE refund_items
  ADD COLUMN disposition text NOT NULL DEFAULT 'NONE' CHECK (disposition IN ('NONE','RESTOCK','READY_PORTION','WASTE'));

-- Cetak logo (bitmap ESC/POS) di kepala struk pelanggan dan halaman tes. Dapat dimatikan per printer bila printer tidak cocok.
ALTER TABLE printers ADD COLUMN print_logo boolean NOT NULL DEFAULT true;

-- Jumlah kolom (karakter per baris) per printer. NULL = otomatis dari lebar kertas (58 mm = 32, 80 mm = 48).
-- Dipakai bila printer nyata mencetak lebih sempit/lebar dari asumsi (mis. printer 80 mm dengan kepala 384 dot ~ 32 kolom).
ALTER TABLE printers ADD COLUMN columns integer CHECK (columns IS NULL OR columns BETWEEN 20 AND 64);

# Persediaan & Pembelian (Fase 8)

## Yang ada
- **Master**: kategori bahan, bahan (satuan dasar, stok minimum, aktif/nonaktif), **konversi satuan eksplisit per bahan** (mis. 1 kg = 1.000 g). Satuan tanpa konversi terdaftar **ditolak**, tidak ditebak.
- **Buku besar stok** `stock_movements`: append-only (trigger DB menolak UPDATE/DELETE). Jenis: `OPENING`, `RECEIPT`, `ADJUSTMENT`, `WASTE`, `OPNAME`. Tiap baris menyimpan perubahan, saldo sesudahnya, pelaku, penyetuju, alasan, referensi. Saldo di `inventory_balances` (CHECK ≥ 0; perubahan yang membuat stok negatif ditolak `INSUFFICIENT_STOCK`, aman terhadap permintaan bersamaan).
- **Saldo awal & stock opname**: hitungan fisik menjadi saldo baru. Bahan tanpa riwayat → `OPENING`; selain itu → `OPNAME` dengan selisih. Idempoten per id opname.
- **Harga stok (opsional)**: opname dan koreksi penambahan boleh menyertakan harga per satuan dasar; tanpa harga stok ditandai "belum diisi" dan tidak dihitung nol. Lihat `docs/costing.md`.
- **Waste** (alasan wajib) dan **koreksi** (alasan wajib, selisih bertanda). Semua diaudit; kirim ulang dengan id yang sama tidak menggandakan.
- **Peringatan stok minimum** (`GET /inventory/alerts`, banner di UI).
- **Kartu stok** per bahan (riwayat + saldo berjalan).
- **Supplier**, **Purchase Order** (DRAFT → SUBMITTED → PARTIALLY_RECEIVED/RECEIVED, atau CANCELLED dengan alasan; nomor `PO-YYMMDD-NNN`), **penerimaan barang** parsial/penuh. Penerimaan menghasilkan movement `RECEIPT` dengan biaya per satuan dasar (harga ÷ faktor), idempoten per id penerimaan, tidak boleh melebihi sisa pesanan. PO yang sudah menerima barang tidak bisa dibatalkan.
- Jumlah dihitung dalam `numeric(14,3)` di database (bukan float JS): 0,1 + 0,2 = 0,3 tepat.

## Izin (keputusan saya — mohon konfirmasi)
| Izin | Boleh | Role bawaan |
|---|---|---|
| `inventory.view` | lihat stok/PO/supplier | Inventory, Supervisor, Manager, Owner |
| `inventory.manage` | bahan, konversi, supplier, PO, penerimaan | Inventory, Manager, Owner |
| `inventory.waste` | catat waste | Inventory, Supervisor, Manager, Owner |
| `inventory.approve` | koreksi stok & stock opname | Supervisor, Manager, Owner |
| `inventory.costing` | ganti metode valuasi (rata-rata bergerak / FIFO) | Owner |
Persetujuan = pelaku yang berizin `approve` (dicatat sebagai `approved_by`). Belum ada alur dua orang (usul → setuju) dan belum ada ambang nominal.

## SENGAJA BELUM ADA (menunggu keputusan owner — CLAUDE.md §5.10–5.11)
- **Resep/BOM dan pengurangan stok otomatis saat penjualan.** (Sudah ada, lihat `docs/recipes.md`; paragraf ini usang.) Perlu diputuskan: kapan stok berkurang (saat kirim ke dapur? saat bayar?), dan bagaimana stok kembali saat void/refund. Perlu juga data resmi takaran per menu — tidak saya karang.
- **Valuasi stok** (metode biaya: rata-rata bergerak/FIFO) dan laporan nilai stok. Biaya per satuan dasar hanya dicatat pada movement penerimaan.
- Pembelian: tidak ada pembayaran/utang supplier, pajak/diskon PO, dan penerimaan di atas jumlah pesanan.
- UI: modal di POS (tombol **Stok**) untuk tablet/gudang; belum ada admin dashboard terpisah. Belum ada impor Excel.
- Stok opname adalah satu langkah (tanpa draf/penghitungan ulang).

# Resep/BOM, pemotongan stok, dan porsi siap saji

Keputusan owner: stok berkurang saat ada order (dikirim ke dapur); item yang sudah matang lalu dibatalkan boleh diberikan ke customer berikutnya yang memesan menu sama; **lama porsi matang ditahan bisa diatur di pengaturan, default 30 menit**.
Migrasi `0010_recipes`. Tabel: `recipes`, `recipe_items`, `item_consumptions`, `ready_portions`, `portion_claims`; kolom `stores.ready_portion_hold_minutes`; jenis gerakan stok baru `SALE` dan `SALE_RETURN`.

## Resep
- Satu resep per menu: bahan, jumlah, satuan (konversi ke satuan dasar eksplisit, satuan tanpa konversi ditolak). **Tidak ada takaran bawaan**; isi dari data resmi dapur.
- Status `DRAFT` (tidak memotong stok) atau `CONFIRMED` (memotong). Menyimpan/mengubah resep selalu mengembalikannya ke draf; konfirmasi butuh izin `inventory.approve`, mengubah butuh `inventory.manage`.
- Setiap pemotongan disimpan per item order (`item_consumptions`), jadi mengubah resep tidak mengubah histori.

## Alur stok
| Kejadian | Efek |
|---|---|
| Order dikirim ke dapur | Stok dipotong sesuai resep terkonfirmasi (`SALE`, merujuk item order). |
| Stok kurang | **Penjualan tidak diblokir.** Terpotong sebatas saldo; kekurangan tercatat di `item_consumptions` dan audit `recipe.stock_shortfall`. |
| Item dibatalkan saat dapur NEW/PREPARING (atau seluruh order dibatalkan) | Stok dikembalikan (`SALE_RETURN`). |
| Item dibatalkan saat READY (sudah matang) | Stok **tidak** kembali. Jadi porsi siap saji sampai batas waktu; bila batas = 0 dicatat sebagai terbuang (audit `recipe.cooked_item_wasted`). |
| Pesanan berikutnya memesan menu yang sama | Saat Kirim ke dapur, POS menawarkan porsi siap saji (kasir bisa menolak). Bila dipakai: stok tidak dipotong lagi dan item langsung berstatus READY di KDS. |
| Item yang memakai porsi dibatalkan | Porsi dikembalikan ke daftar dengan batas waktu aslinya. |
| Melewati batas waktu | Porsi ditandai `EXPIRED` (audit `recipe.portion_expired`); tidak bisa dipakai. Stok sudah terpotong sejak awal. |

Batas waktu dihitung dari saat item **ditandai matang** di dapur, bukan saat dibatalkan. Pengaturan: `GET/PUT /recipes/settings` (`readyPortionHoldMinutes`, 0–1440; 0 = tidak dipakai ulang; ubah butuh `inventory.approve`, tercatat di audit). Perubahan berlaku untuk pembatalan berikutnya.

## Refund setelah bayar (migrasi 0020)
Tiap item refund punya pilihan nasib bahan (`disposition`), divalidasi server terhadap status dapur; kosong = server memilih otomatis.
| Status dapur saat refund | Pilihan yang boleh | Bawaan |
|---|---|---|
| Belum diolah (NEW/PREPARING) | `RESTOCK`, `WASTE` | `RESTOCK`: bahan kembali sebanding jumlah refund (`SALE_RETURN`) |
| Matang, belum disajikan (READY) | `READY_PORTION`, `WASTE` | `READY_PORTION`: masuk daftar porsi siap saji (batas waktu pengaturan; 0 = dicatat terbuang) |
| Sudah disajikan (SERVED) | `WASTE` saja | `WASTE`: **tidak dioper ke pelanggan lain** (keamanan pangan) |
`WASTE` tidak membuat gerakan stok baru karena stok sudah terpotong saat dikirim ke dapur; dicatat di `refund_items.disposition` dan audit (`recipe.cooked_item_wasted`, `via: refund`). Pilihan yang tidak diizinkan ditolak `INVALID_DISPOSITION`. Item tanpa resep terkonfirmasi: disposisi `NONE`, tanpa efek stok. POS: dialog refund menampilkan pilihan per item. Refund yang dikirim ulang tidak mengembalikan stok dua kali (idempoten per `id` refund).

## Stok modifier (migrasi 0021) — NONAKTIF bawaan
- Tabel `modifier_stock_items`: per modifier, bahan + efek `ADD` (tambah pemakaian) atau `SUBTRACT` (kurangi) + takaran per 1 porsi menu. Flag `stores.modifier_stock_enabled` (default `false`).
- Selama nonaktif, aturan boleh disiapkan tetapi **stok tidak berubah**. Saat aktif, saat order dikirim ke dapur: pemakaian per bahan = resep dasar + Σ efek modifier yang dipilih (× jumlah porsi). Hanya untuk menu yang **resep dasarnya terkonfirmasi**; hasil ≤ 0 tidak memotong. Nilai aktual tersimpan di `item_consumptions`, jadi pembatalan dan refund mengembalikan sesuai konsumsi nyata.
- API: `GET /recipes/modifier-stock`, `PUT /recipes/modifier-stock/:modifierId` (`inventory.manage`, ganti seluruh aturan), `PUT /recipes/modifier-stock/enabled` (`inventory.approve`, tercatat di audit `recipe.modifier_stock_toggled`).
- Admin: tab Resep → "Stok modifier" (lencana AKTIF/NONAKTIF, tombol aktifkan, editor aturan). **Tidak ada takaran bawaan**; isi dari data resmi dapur. Mengaktifkan berarti owner menyetujui semua aturan yang tersimpan; perubahan hanya berlaku untuk order yang dikirim setelahnya.

## API
`GET /recipes`, `PUT /recipes/:productId`, `POST /recipes/:productId/confirm|unconfirm`, `GET /recipes/portions`, `GET/PUT /recipes/settings`, `GET /orders/:id/portion-offers`, `POST /orders/:id/send` (body opsional `usePortionItemIds`).

## UI
- Admin: tab **Resep** (resep per menu, konfirmasi, pengaturan lama tahan, daftar porsi siap saji).
- POS: modal "Ada porsi siap saji" muncul saat Kirim ke dapur bila ada yang cocok.

## Batas saat ini
- Porsi hanya dipakai untuk **satu baris item utuh** (jika jumlah porsi tersedia ≥ jumlah item); tidak ada pemakaian sebagian.
- Modifier memengaruhi stok **hanya bila fitur diaktifkan owner** (nonaktif bawaan; lihat bagian Stok modifier).
- Pengiriman ke dapur butuh koneksi (seperti sebelumnya), jadi pemotongan stok tidak terjadi offline.
- Biaya bahan per pemakaian dicatat untuk HPP (lihat `docs/costing.md`); laporan stok tetap menampilkan saldo dan gerakan.

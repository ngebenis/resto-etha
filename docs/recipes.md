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

## API
`GET /recipes`, `PUT /recipes/:productId`, `POST /recipes/:productId/confirm|unconfirm`, `GET /recipes/portions`, `GET/PUT /recipes/settings`, `GET /orders/:id/portion-offers`, `POST /orders/:id/send` (body opsional `usePortionItemIds`).

## UI
- Admin: tab **Resep** (resep per menu, konfirmasi, pengaturan lama tahan, daftar porsi siap saji).
- POS: modal "Ada porsi siap saji" muncul saat Kirim ke dapur bila ada yang cocok.

## Batas saat ini
- Porsi hanya dipakai untuk **satu baris item utuh** (jika jumlah porsi tersedia ≥ jumlah item); tidak ada pemakaian sebagian.
- Modifier belum memengaruhi stok.
- Refund item yang sudah disajikan tidak mengembalikan stok.
- Pengiriman ke dapur butuh koneksi (seperti sebelumnya), jadi pemotongan stok tidak terjadi offline.
- Resep belum dihitung ke HPP/laba; laporan stok tetap menampilkan saldo dan gerakan.

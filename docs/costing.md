# Valuasi stok dan HPP

Nilai stok dan HPP (harga pokok bahan) dihitung dari **harga beli bahan**. Metode dapat dipilih: **rata-rata bergerak** (bawaan) atau **FIFO**, dan bisa diganti kapan saja oleh owner.

## Cara kerja

- Setiap stok masuk (penerimaan barang, opname/koreksi yang menambah, bahan kembali dari refund/batal) membuat satu **lapisan harga** (`stock_cost_layers`: jumlah, sisa, harga per satuan dasar).
- Setiap bahan juga punya **rata-rata** (`inventory_balances.avg_cost`), dihitung ulang tiap ada stok masuk yang harganya diketahui: `(stok berharga × rata-rata lama + masuk × harga) ÷ (stok berharga + masuk)`.
- Stok keluar (dipakai resep, waste, koreksi/opname kurang) **selalu menghabiskan lapisan terlama dulu** (urutan fisik). Nilai yang dicatat mengikuti metode toko:
  - `AVERAGE`: jumlah berharga × rata-rata.
  - `FIFO`: jumlah × harga lapisan yang terpakai.
- Karena kedua data selalu dipelihara, **mengganti metode tidak perlu hitung ulang**. Penggantian hanya berlaku untuk pergerakan **sesudahnya**: tiap pergerakan menyimpan snapshot `cost_method`, `cost_value`, `cost_unknown_qty` (tabel `stock_movements` append-only), sehingga riwayat tidak berubah.
- Contoh: beli 10 kg @80.000 lalu 10 kg @100.000; pakai 5 kg → rata-rata Rp450.000 (5 × 90.000), FIFO Rp400.000 (5 × 80.000).

## Stok tanpa harga

Harga **tidak wajib** diisi saat stok awal/opname (keputusan owner). Stok tanpa harga:
- masuk sebagai lapisan dengan harga kosong (`unit_cost NULL`), **bukan nol**;
- dipakai lebih dulu bila lapisannya paling lama, dan pemakaiannya dicatat sebagai `cost_unknown_qty` (nilai Rp0 hanya untuk bagian itu, ditandai);
- di laporan ditandai "harga belum diisi" / "HPP belum lengkap". Isi harga lewat penerimaan barang (PO) atau koreksi stok dengan harga.

## Biaya pada penjualan, pembatalan, dan refund

- Saat order dikirim ke dapur dan resep terkonfirmasi memotong stok, biaya tiap bahan disimpan di `item_consumptions` (`cost_value`, `cost_unknown_qty`).
- **Batal sebelum matang** dan **refund RESTOCK** mengembalikan bahan dengan **biaya yang sama saat dipotong** (bukan harga hari ini) sebanding jumlahnya; bagian yang dulu tanpa harga kembali tanpa harga. Nilai stok dan HPP tetap konsisten.
- Refund **Terbuang**/porsi siap saji tidak mengembalikan stok, sehingga biayanya tetap menjadi HPP (bahan memang sudah terpakai/terbuang).
- Item yang memakai **porsi siap saji** tidak punya HPP sendiri; biayanya sudah tercatat pada pesanan asal.

## Pengaturan dan izin

| Aksi | Endpoint | Izin |
|---|---|---|
| Lihat metode | `GET /inventory/costing` | `inventory.view` |
| Ganti metode | `PUT /inventory/costing` `{method:'AVERAGE'|'FIFO'}` | `inventory.costing` (owner saja) |
| Nilai stok | `GET /inventory/valuation` | `inventory.view` |
| Laporan HPP | `GET /reports/cogs` (+ `/pdf` `/xlsx` `/csv`) | `report.view` + `inventory.view` |

Penggantian metode tercatat di audit (`inventory.costing_changed`). Pada database yang sudah ada, izin `inventory.costing` hanya diberikan ke role Owner oleh migrasi 0022; role lain dapat diberi lewat Role & izin.
Harga opsional bisa diisi di: opname (`lines[].unitCost`), koreksi (`unitCost`, hanya bila selisih positif), penerimaan barang (otomatis dari harga PO per satuan dasar).

## Laporan HPP & nilai stok

Admin → Laporan → "HPP & nilai stok" (juga PDF/Excel/CSV):
- per produk: penjualan bersih (definisi sama dengan laporan Produk), HPP bahan, laba kotor, margin, dan status HPP "Lengkap/Belum lengkap";
- kerugian stok pada periode (waste, koreksi, opname yang mengurangi), dinilai;
- nilai stok saat ini dengan metode aktif.

**Laba kotor bahan bukan laba bersih**: belum dikurangi gaji, sewa, listrik, dan biaya operasional. Produk tanpa resep terkonfirmasi tidak punya HPP dan ditandai belum lengkap (tidak dianggap gratis).

## Keterbatasan

- Saldo yang sudah ada saat migrasi 0022 dianggap satu lapisan **tanpa harga** (riwayat lama tidak cukup untuk menebak harga).
- Hanya bahan yang tercatat di resep terkonfirmasi yang masuk HPP; takaran resep resmi masih harus diisi owner.
- Pembulatan: harga per satuan 4 desimal, nilai ditampilkan dibulatkan ke Rupiah.
- Perlakuan tidak ada: biaya tenaga kerja atau overhead per menu.

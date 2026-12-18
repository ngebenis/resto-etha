# Denah meja Resto Etha

Sumber: denah gambar tangan dari owner. Hanya **meja makan pelanggan** yang masuk aplikasi
(kasir, dapur, checker, minuman, tangga, wastafel, musik diabaikan).

## Model
- Satu meja fisik panjang = **2 slot**, `A` (kanan) dan `B` (kiri). Tiap slot adalah baris `dining_tables`
  sendiri, jadi punya order/tagihan sendiri. Dua slot yang dipakai satu rombongan bisa digabung dengan
  fitur *merge bill* yang sudah ada.
- Meja tunggal: `1` dan `16`. Meja berslot: `2A/2B` … `15A/15B`, `17A/17B`. Kolom tengah: `1T` … `6T`.
- Total **38 slot**. `table_number` (1–38) tetap kunci internal; yang tampil ke pengguna adalah
  `table_label` (migrasi `0023_table_labels`, unik per toko, 1–12 karakter, dapat diubah di Admin → Meja).
- Pemetaan nomor internal → label: 1→1, 2..29→2A,2B,…,15A,15B, 30→16, 31–32→17A,17B, 33–38→1T–6T.

## Menerapkan ke database yang sudah ada
Seed database baru langsung memakai denah ini. Untuk database lama (17 meja):

```bash
npm run db:apply-layout -- --yes
```

Perintah ini menolak berjalan bila ada order OPEN/WAITING_PAYMENT, bekerja dalam satu transaksi,
menaikkan `layout_revision` (tablet lain menerima pembaruan), dan menulis audit `table.layout.standard_applied`.
Posisi masih bisa disesuaikan di POS (mode edit layout) setelah itu.

## Catatan
- Koordinat tata letak ada di `apps/api/src/db/floor-layout.ts` (kanvas ±1050×750).
- Teks meja di UI/struk/laporan memakai `tableText()` dari `packages/shared`.
- Belum dicoba di tablet fisik; kecocokan ukuran slot dengan meja nyata perlu dinilai owner.

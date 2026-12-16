# Dashboard admin (`apps/admin`)

React + Vite + TypeScript + Tailwind, memakai API yang sama (`@resto/api-client`). Jalankan `npm run dev:admin` (http://localhost:5175) atau service `admin` di Docker Compose (port 8082, batasi ke LAN/jaringan admin). Login memakai akun biasa; perangkat tercatat sebagai jenis `ADMIN` dan bisa dicabut dari tab Perangkat.

Tab yang tampil mengikuti izin akun (disaring di UI, tetapi **backend tetap memeriksa tiap permintaan**):
| Tab | Izin | Fungsi |
|---|---|---|
| Pengguna | `user.manage` | Buat pengguna, ubah nama/role, reset password, aktif/nonaktif |
| Role & izin | `role.manage` | Daftar role, buat role kustom, atur izin per role (berlaku segera) |
| Perangkat | `device.manage` | Lihat perangkat, cabut/pulihkan |
| Menu & modifier | `menu.view` (ubah: `menu.manage`) | Kategori, produk, harga, tandai habis/sembunyikan; grup modifier, pilihan, tautan ke produk |

Aturan yang ditegakkan server: tidak ada eskalasi hak (hanya bisa memberi/mencabut izin yang Anda miliki), selalu tersisa admin, password tidak masuk audit, semua aksi tercatat.
Role tanpa satu pun izin modul (mis. Kitchen) hanya melihat pesan “tidak punya izin”; Kasir hanya melihat Menu (baca saja).

Belum ada: laporan/dashboard angka (masih di modal POS), mengelola meja/denah dan printer dari admin, riwayat audit log di UI, menghapus (hanya nonaktifkan/sembunyikan).

## Laporan
Tab **Laporan** (izin `report.view`; tab Gaji butuh `hr.view`) memakai endpoint `/reports/*` yang sama dengan aplikasi POS, jadi angkanya identik: ringkasan, penjualan, produk/kategori, pembayaran (dengan rekonsiliasi), kasir, batal & refund, pengeluaran, gaji, shift, pembelian, dan stok. Penjualan dihitung menurut tanggal order dibayar; angka ini bukan laba. Uji: `scripts/e2e-admin-reports.cjs`.

## Meja & printer
- **Meja** (izin `table.view` untuk melihat, `table.manage` untuk mengubah): tambah meja (nomor, nama, kapasitas, bentuk; masuk ke area aktif pertama), ubah nama/kapasitas/**area**, nonaktifkan/aktifkan. Meja dengan order aktif ditolak server saat dinonaktifkan. Posisi dan ukuran di denah tetap diatur lewat mode edit di POS (butuh `table.layout.edit` dan kontrol revisi).
- **Printer** (izin `printer.manage`): tambah, ubah nama/IP/port/lebar kertas, nonaktifkan, cetak tes, lihat pekerjaan cetak terakhir dan coba ulang yang gagal. IP harus IPv4 (validasi di server). Belum diuji dengan printer fisik.
- Uji: `scripts/e2e-admin-devices.cjs`.

## Resep
Tab **Resep** (lihat `docs/recipes.md`): isi bahan per menu, konfirmasi (izin `inventory.approve`), atur lama porsi matang ditahan (default 30 menit), dan lihat porsi siap saji. Uji: `scripts/e2e-recipes.cjs`.

## Audit log
Tab **Audit log** (izin `audit.view`: Owner dan Manager): daftar aksi penting dengan waktu (WIB), pelaku, perangkat, aksi, dan entitas; tombol **Detail** menampilkan metadata JSON dan ID request. Filter: rentang tanggal (default 7 hari), jenis aksi (per kelompok atau aksi tertentu), pelaku, cari teks (aksi, ID entitas, isi metadata), dan ID entitas; hasil dimuat 50 per halaman dengan kursor ("Muat lebih banyak").
API: `GET /audit-logs`, `GET /audit-logs/actions`, `GET /audit-logs/actors` — hanya baca, tidak ada endpoint ubah/hapus. Uji: `apps/api/test/audit.spec.ts`, `scripts/e2e-audit.cjs`.
Catatan: label bahasa Indonesia baru ada untuk aksi yang umum; aksi lain tampil dengan kode aslinya.

### Area meja
Di tab **Meja** (bagian "Area"; izin `table.manage`, melihat butuh `table.view`). API: `GET/POST /tables/areas`, `PATCH /tables/areas/:id`, `POST /tables/areas/:id/deactivate|activate`.
- Buat area dan ubah nama (nama unik per toko, tanpa beda huruf besar/kecil). Memindahkan meja ke area lain lewat tombol **Ubah** pada baris meja.
- **Area tidak dihapus** (meja dan riwayat merujuknya); hanya dinonaktifkan. Server menolak (409) jika area masih punya meja yang belum nonaktif (`AREA_HAS_ACTIVE_TABLES`) atau jika itu area aktif terakhir (`LAST_AREA`).
- Meja tidak bisa dibuat/dipindah ke area nonaktif, dan meja di area nonaktif tidak bisa diaktifkan sebelum areanya diaktifkan (`AREA_INACTIVE`).
- Setiap perubahan tercatat di audit log (`area.created|updated|activated|deactivated`), menaikkan revisi layout, dan menyiarkan `table.layout.updated`.
- **Denah POS per area:** bila ada lebih dari satu area aktif, denah POS menampilkan tab per area (dengan jumlah meja terisi) dan satu kanvas per area; dengan satu area tampilannya tidak berubah. Posisi meja tetap per meja, jadi mode edit layout mengatur meja pada tab yang sedang dibuka. Meja di area nonaktif tidak ditampilkan. Berfungsi juga offline (area ikut cache denah).
- **Belum ada:** pengurutan area lewat UI (API `sortOrder` sudah ada).

### Stasiun dapur (Dapur Utama / Dapur Minuman)
- Setiap produk punya **stasiun dapur** (pilihan di tab Menu, tampil bila ada lebih dari satu stasiun). Produk baru default **Dapur Utama**. Seed contoh: kategori Minuman → Dapur Minuman, Makanan → Dapur Utama.
- Satu order campuran menghasilkan **satu tiket per stasiun**. Tiket tambahan (`TAMBAHAN #n`) dihitung **per stasiun**: item pertama yang masuk ke stasiun lain adalah tiket pertama stasiun itu.
- **KDS:** tab "Semua / Dapur Utama / Dapur Minuman" di header; pilihan disimpan di perangkat (`localStorage`), jadi tablet bar cukup memilih sekali. Tablet bar sebaiknya login dengan user dapur yang sama dan memilih tab Dapur Minuman.
- **Printer dapur:** atur printer dapur per stasiun (tab Printer) agar tiket minuman keluar di bar.
- Pada database yang sudah berjalan, stasiun "Dapur Minuman" dibuat saat seed dijalankan; produk lama tetap di stasiunnya sampai Anda ubah di tab Menu. Menambah/mengganti nama stasiun lain belum ada UI-nya.


## Stasiun dapur
Tab **Stasiun dapur** (izin `menu.manage`): tambah stasiun, ganti nama, nonaktifkan/aktifkan (`/kitchen/stations/manage`, `POST /kitchen/stations`, `PATCH /kitchen/stations/:id`). "Dapur Utama" bawaan dan terkunci karena menjadi tujuan produk tanpa stasiun. Nonaktif ditolak bila masih ada produk aktif atau item dapur belum selesai disajikan. Produk dipasang ke stasiun di tab Menu; KDS otomatis menampilkan tab stasiun baru.

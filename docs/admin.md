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
- **Meja** (izin `table.view` untuk melihat, `table.manage` untuk mengubah): tambah meja (nomor, nama, kapasitas, bentuk; masuk ke area pertama), ubah nama/kapasitas, nonaktifkan/aktifkan. Meja dengan order aktif ditolak server saat dinonaktifkan. Posisi dan ukuran di denah tetap diatur lewat mode edit di POS (butuh `table.layout.edit` dan kontrol revisi).
- **Printer** (izin `printer.manage`): tambah, ubah nama/IP/port/lebar kertas, nonaktifkan, cetak tes, lihat pekerjaan cetak terakhir dan coba ulang yang gagal. IP harus IPv4 (validasi di server). Belum diuji dengan printer fisik.
- Uji: `scripts/e2e-admin-devices.cjs`.

## Resep
Tab **Resep** (lihat `docs/recipes.md`): isi bahan per menu, konfirmasi (izin `inventory.approve`), atur lama porsi matang ditahan (default 30 menit), dan lihat porsi siap saji. Uji: `scripts/e2e-recipes.cjs`.

## Audit log
Tab **Audit log** (izin `audit.view`: Owner dan Manager): daftar aksi penting dengan waktu (WIB), pelaku, perangkat, aksi, dan entitas; tombol **Detail** menampilkan metadata JSON dan ID request. Filter: rentang tanggal (default 7 hari), jenis aksi (per kelompok atau aksi tertentu), pelaku, cari teks (aksi, ID entitas, isi metadata), dan ID entitas; hasil dimuat 50 per halaman dengan kursor ("Muat lebih banyak").
API: `GET /audit-logs`, `GET /audit-logs/actions`, `GET /audit-logs/actors` — hanya baca, tidak ada endpoint ubah/hapus. Uji: `apps/api/test/audit.spec.ts`, `scripts/e2e-audit.cjs`.
Catatan: label bahasa Indonesia baru ada untuk aksi yang umum; aksi lain tampil dengan kode aslinya.

# Panduan Operasional Resto Etha (Santiga Seafood Abeng)

Panduan pemakaian sehari-hari untuk **Kasir**, **Dapur**, dan **Admin/Backend**.
Ditulis berdasarkan fitur yang sudah terpasang dan teruji otomatis; disusun agar orang yang jaga
toko bisa mengikuti langkah demi langkah tanpa membaca spek teknis.

> ⚑ = aturan bisnis yang **belum diputuskan owner** dan masih memakai nilai bawaan. Lihat
> `docs/sop.md` dan `docs/status.md` untuk daftar lengkapnya. Dokumen ini mengikuti apa yang
> **sudah** berjalan di aplikasi, bukan yang direncanakan.

---

## 1. Gambaran umum

| Aplikasi | Dipakai oleh | Alamat (dev) | Cara akses |
|---|---|---|---|
| **POS** | Kasir | `http://<ip-server>:5173` | Browser di tablet, atau APK Android |
| **KDS** (layar dapur) | Dapur | `http://<ip-server>:5174` | Browser layar penuh di tablet dapur |
| **Admin** | Owner / Manager | `http://<ip-server>:5175` | Browser di laptop/HP owner |

- Satu server (mini PC) memegang **semua data** (PostgreSQL). Tablet hanya "layar".
- Setiap pengguna punya **username + password** dan **role** (Owner, Manager, Supervisor, Kasir,
  Dapur, dll.) yang menentukan menu/izin yang tampil.
- **Denah meja**: 38 slot — `1`, `2A`–`15B`, `16`, `17A`/`17B`, `1T`–`6T`. Satu meja fisik
  panjang = 2 slot (A/B) yang bisa digabung satu rombongan lewat **Gabung tagihan**.

### Akun default (development, `SEED_DEMO=true`)
`owner/owner123`, `manager/demo123`, `kasir/demo123`, `dapur/demo123`.
Di **production** hanya ada `owner` (password dari `SEED_OWNER_PASSWORD`); ganti segera setelah login.

---

## 2. Kasir — panduan lengkap

### 2.1 Login
1. Buka POS (browser ke `http://<ip-server>:5173`, atau buka APK).
2. **APK**: isi **Alamat server** = `IP-server:3000` (mis. `192.168.1.10:3000`) → **Simpan & hubungkan**.
   Browser biasa tidak perlu langkah ini.
3. Isi **Username** dan **Password** → masuk.
4. Perhatikan badge koneksi di pojok kiri atas:
   - **Online** = normal.
   - **Offline** = lihat §2.8 (hanya bisa buka order + isi draft).

### 2.2 Buka shift (wajib, sekali per sesi kerja)
1. Tombol **○ Buka shift** di header.
2. **Saldo kas awal (uang di laci)**: hitung uang receh/awal di laci, isi nominalnya.
3. Simpan. Status berubah jadi **● Shift terbuka**.
   > Tunai dan pengeluaran laci **hanya bisa** dilakukan saat shift terbuka.

### 2.3 Melayani order
1. Di denah, ketuk **meja** yang kosong (status EMPTY) → terbuka layar order.
   - Meja dengan **lebih dari satu tagihan** (hasil pisah tagihan) → muncul pemilih tagihan.
2. **Tambah menu**: ketuk produk.
   - Produk dengan **modifier** (mis. level pedas, tanpa sambal) → muncul pemilih pilihan;
     wajib diisi sesuai batas min/max sebelum bisa lanjut.
   - Produk tanpa modifier → langsung masuk keranjang.
3. **Ubah jumlah**: tombol **Tambah / Kurangi**.
4. **Catatan per item**: isi (contoh "tanpa sambal") → **Simpan catatan**.
5. **Kirim ke dapur** → order masuk KDS dan tiket dapur dicetak (bila ada printer dapur).
   - Bila ada **porsi siap saji** (menu matang yang dibatalkan pelanggan lain), muncul tawaran;
     bisa dipakai (tidak motong stok) atau ditolak.
6. Tambahan item setelah kirim → **Kirim ke dapur** lagi → di KDS jadi tiket **TAMBAHAN #n**.

### 2.4 Checkout & pembayaran
Saat pelanggan minta bon: tombol **Checkout**.

**Tunai**
1. Pilih **Tunai**.
2. Isi **Uang diterima** (jumlah yang diserahkan pelanggan).
3. Sistem menghitung **Kembalian** → serahkan.

**QRIS statis**
1. Pilih **QRIS** → tampil QR restoran ke pelanggan.
2. **Cek di aplikasi/kanal merchant** bahwa uang masuk dengan nominal tepat.
   ⚠️ Jangan verifikasi hanya dari screenshot/pengakuan pelanggan.
3. Kalau masuk: **Verifikasi** + isi no. referensi.
4. Kalau tidak masuk: **Tolak** + isi alasan.

Setelah pembayaran **terverifikasi**, struk otomatis dicetak (bila ada printer struk aktif).
Struk gagal cetak = pembayaran tetap sah; cetak ulang dari **Riwayat** (lihat §2.6).

### 2.5 Pengeluaran, cash-in, dan titipan (dari laci)

**Pengeluaran laci** (tombol **Pengeluaran**, butuh shift terbuka):
1. Pilih kategori, isi nominal, keterangan, no. nota, dan (opsional) **foto bukti**.
2. Sumber dana **laci** = mengurangi kas saat tutup shift; **sumber lain** = tidak.
3. ⚑ Di atas batas persetujuan (bila diatur) → status menunggu persetujuan manager.

**Cash-in** (tombol **Cash-in**, butuh shift terbuka):
- Tarik tunai ATM / modal owner / uang masuk lain → menambah kas laci.
- **Tarik ATM** otomatis mencatat mutasi keluar di rekening bank.
- **Setor tunai ke bank** dan **penarikan owner** juga dari sini (jenis "uang keluar laci").
- ⚑ Di atas batas nominal (bila diatur) → antrean persetujuan; **shift tidak bisa ditutup**
  selama ada yang menunggu.

**Titipan** (tombol **Titipan**, mis. krupuk penitip):
- Catat **QRIS diterima** atas nama penitip (wajib verifikasi + bukti referensi).
- Catat **tunai dibayar** ke penitip dari laci (tidak boleh melebihi saldo penitip / kas laci).

### 2.6 Riwayat & refund (hanya yang berizin)
1. Tombol **Riwayat** → daftar order lunas.
2. **Refund / koreksi**: pilih order → pilih item + qty + alasan.
   - Kasir **tidak punya** izin ini; hanya Owner/Manager/Supervisor (`order.refund`).
   - Refund tunai → dari laci shift (harus cukup saldo).
   - Refund QRIS → dana dikembalikan manual di luar sistem; isi referensi bukti transfer.
   - Pilihan nasib bahan per item sesuai status dapur (kembali stok / porsi siap saji / terbuang).
3. **Cetak ulang struk** (tombol di order): wajib alasan, struk bertanda **SALINAN #n**, diaudit.

### 2.7 Tutup shift
1. Tombol **● Shift terbuka** → **Tutup Shift Kasir**.
2. Hitung uang fisik di laci → isi **Uang fisik hasil hitung**.
3. Sistem membandingkan dengan **kas seharusnya** (awal + tunai + cash-in − refund − pengeluaran laci − upah).
4. Bila ada **selisih** → wajib isi **Alasan selisih (wajib)**.
5. **Tutup shift**. ⚑ Persetujuan supervisor belum diwajibkan (kasir = owner).

### 2.8 Mode offline
- Badge **Offline** → hanya bisa **buka order + tambah/ubah/hapus item draft & catatan**.
- **Kirim ke dapur, checkout, pembayaran (tunai/QRIS), pindah meja, refund, edit layout, shift**
  **tidak bisa** offline.
- Sampaikan pesanan ke dapur secara lisan; tahan pembayaran sampai **Online**.
- Setelah pulih: buka **Sinkron** → selesaikan konflik (mis. meja sudah dipakai tablet lain).
- **Jangan** Clear data / uninstall selama ada antrean offline (badge merah / >30 mnt).

---

## 3. Dapur — panduan KDS

1. Buka KDS di tablet dapur (`http://<ip-server>:5174`), login dengan akun dapur.
2. Layar menampilkan **tiket urut masuk** per stasiun.
3. **Ubah status item** (tombol pada tiap item):
   - **BARU** → **Mulai masak** → **DIMASAK**
   - **DIMASAK** → **Siap** → **SIAP**
   - **SIAP** → **Disajikan** → **DISAJIKAN**
4. **Tiket bertanda kuning "TAMBAHAN #n"** = item susulan — masak segera.
5. **Item DIBATALKAN** tampil merah + alasan — **jangan dimasak**.
6. Tab stasiun di header: **Semua / Dapur Utama / Dapur Minuman** (pilihan tersimpan di tablet).
   Tablet bar cukup pilih **Dapur Minuman** sekali.
7. Layar putus: tunggu "tersambung kembali" (status diambil ulang otomatis); kalau lama, minta
   kasir membacakan pesanan dari POS.

---

## 4. Admin / Backend — panduan lengkap

Login ke `http://<ip-server>:5175` dengan akun Owner/Manager. Tab yang tampil mengikuti izin.

### 4.1 Pengguna, role, perangkat
- **Pengguna** (`user.manage`): buat pengguna, ubah nama/role, reset password, aktif/nonaktif.
  - Tidak bisa eskalasi hak, selalu tersisa admin, semua diaudit.
- **Role & izin** (`role.manage`): buat role kustom, atur izin per role (berlaku segera).
- **Perangkat** (`device.manage`): lihat/cabut/pulihkan perangkat (tablet). Cabut = login di
  perangkat itu langsung tidak berlaku.

### 4.2 Menu & modifier (`menu.view` / `menu.manage`)
- Kategori, produk, harga, tandai **Habis** / sembunyikan.
- **Stasiun dapur** tiap produk (bila ada >1 stasiun): produk baru default **Dapur Utama**.
- Grup modifier, pilihan, tautan ke produk (min/max pilihan).
- **Kepiting (8 varian)** berharga 0 & "Habis" dari seed — isi harga pasar & tandai Tersedia.

### 4.3 Meja & area (`table.view` / `table.manage`)
- **Meja**: tambah (nomor, nama, kapasitas, bentuk), ubah nama/kapasitas/**area**, nonaktifkan.
  Meja dengan order aktif ditolak saat dinonaktifkan.
- **Area**: buat/ubah nama; **tidak dihapus**, hanya dinonaktifkan. Server menolak menonaktifkan
  area yang masih punya meja aktif atau area aktif terakhir.
- Posisi meja di denah tetap diatur lewat **mode edit layout di POS** (butuh `table.layout.edit`).
- **Menerapkan denah 38 slot** ke DB lama: `npm run db:apply-layout -- --yes` (tanpa order aktif).

### 4.4 Printer (`printer.manage`)
- Tambah/ubah nama/IP/port/lebar kertas, nonaktifkan, **Cetak tes**, lihat & ulangi pekerjaan gagal.
- Printer struk vs dapur (per stasiun). IP harus IPv4 LAN.
- **Kalibrasi kolom** (80mm ≠ selalu 48 kolom): cetak tes → penggaris `1234...` pas satu baris;
  pecah dua baris = kecilkan kolom, berhenti jauh = besarkan.
- **Logo struk** bisa dimatikan per printer (centang "Cetak logo").

### 4.5 Resep / BOM (`docs/recipes.md`)
- Isi bahan per menu → status **DRAFT** (belum motong stok) → **Konfirmasi** (butuh
  `inventory.approve`) baru memotong stok saat order dikirim ke dapur.
- Atur **lama porsi matang ditahan** (default 30 menit).
- **Stok modifier**: NONAKTIF bawaan; aktifkan hanya setelah takaran diisi (owner menyetujui).

### 4.6 Inventory & pembelian (`docs/inventory.md`)
- Master bahan (satuan dasar, stok minimum, konversi satuan eksplisit).
- Saldo awal / **stock opname**, **waste** (alasan wajib), **koreksi** (alasan wajib).
- **Supplier** + **Purchase Order** (DRAFT → SUBMITTED → diterima sebagian/penuh) + penerimaan.
- Peringatan stok minimum (banner).

### 4.7 Laporan (`report.view`)
Semua angka dibaca langsung dari tabel transaksi (selalu bisa direkonsiliasi), dan **identik**
antara admin, POS, PDF, Excel, CSV:
- Ringkasan/dashboard, penjualan, produk/kategori, pembayaran (rekonsiliasi), kasir,
  batal & refund, pengeluaran, gaji (`hr.view`), shift, pembelian, stok.
- **Arus kas laci**, **Rekening bank**, **Cocok QRIS**, **HPP & nilai stok**, **Titipan**.
- Ekspor: tombol **Unduh PDF / Excel / CSV** (dari browser; bukan dari APK).
- **Definisi**: Penjualan = order PAID menurut tanggal dibayar; **Bersih = Total − refund**,
  **bukan laba** (laba kotor bahan ada di "HPP & nilai stok").

### 4.8 Kas & Bank
- **Buku rekening**: saldo awal + mutasi manual (QRIS masuk, biaya bank, transfer, dll.), batalkan
  dengan alasan (tidak dihapus).
- **Impor mutasi bank (CSV)**: petakan kolom, pratinjau & ubah per baris, anti-ganda otomatis.
- **Rekonsiliasi saldo**: isi tanggal + saldo menurut mutasi bank; selisih wajib dicatat.
- **Batas nominal** cash (izin `cash.approve`): di atas batas → antrean persetujuan.
- **Uang keluar laci** (setor tunai / penarikan owner) untuk shift terbuka.

### 4.9 Gaji (HR) (`hr.view` / `hr.manage` / `payroll.pay`)
- **Karyawan**: nama, jabatan, upah harian, uang makan per kali (tidak ada nominal bawaan).
- **Absensi** harian: hadir FULL/HALF (setengah hari = upah penuh, uang makan 1x).
- **Bonus Sabtu/Minggu** (sukarela, hanya yang hadir), **bonus harian** (wajib catatan),
  **bonus ekstra**.
- **Bayar upah**: pilih sumber (laci shift / lain) → lunasi semua yang belum dibayar sampai tanggal.
- Slip gaji PDF per karyawan (rahasia). Tidak ada kasbon/lembur/potongan.

### 4.10 Audit log (`audit.view`)
- Semua aksi penting dengan waktu (WIB), pelaku, perangkat, aksi, entitas + metadata JSON.
- Filter: rentang tanggal, jenis aksi, pelaku, cari teks, ID entitas.

---

## 5. Backup & pemulihan (pemilik server)

```bash
# backup manual (dari host Docker, folder deploy)
docker compose exec backup bash /backup.sh

# uji restore ke DB sementara (harus RESTORE OK)
cd deploy
docker compose run --rm -T -v "$(pwd)/../scripts/restore.sh:/restore.sh:ro" --entrypoint bash \
  -e BACKUP_ENCRYPT_PASSPHRASE='frasa-anda' backup /restore.sh \
  /backups/resto_etha-XXXX.dump.enc resto_restore
```

- **Harian**: pastikan `deploy/backups/` bertambah; **salin ke media/host lain** (backup di server
  yang sama tidak melindungi dari kerusakan server).
- **Mingguan**: jalankan uji restore.
- **Bulanan**: `npm audit --omit=dev`, pembaruan OS/Docker, rotasi password, cek disk.

### Gangguan umum (ringkas — lengkap di `docs/sop.md`)

| Gejala | Tindakan |
|---|---|
| POS badge **Offline** | Lihat §2.8 |
| Badge **Sync error/konflik** | Buka **Sinkron**, jangan hapus data/logout paksa |
| Badge merah **antrean >30 mnt** | Periksa Wi-Fi/server, jangan Clear data/uninstall |
| Printer mati | Transaksi tetap sah; perbaiki, antrean dikirim ulang otomatis; cetak ulang dari Riwayat |
| Server API/DB mati | `docker compose ps` → `docker compose logs api` → `docker compose up -d`; cek `df -h` |
| Data rusak/salah hapus | Hentikan API, restore backup terbaru, masukkan ulang transaksi setelah backup |

---

## 6. Yang BELUM siap (penting — jangan dianggap final)

- **Uji di tablet Android & printer fisik** belum dilakukan (baru printer tiruan/APK debug).
- **TLS/HTTPS di LAN** belum ada → kredensial terlihat di LAN; pakai Wi-Fi WPA2/3 terpisah tamu.
- **Pajak & service charge** default **0%** (owner belum menetapkan).
- **Resep/BOM** kosong (menunggu data resmi) → HPP belum lengkap.
- **UAT** oleh kasir/dapur/manager sungguhan + konfirmasi SOP belum dilakukan.

Rincian lengkap: `docs/status.md`, `docs/security.md`, `docs/sop.md`.

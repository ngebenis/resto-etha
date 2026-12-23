# Printer & Struk (Fase 7)

## Arsitektur
- **Printer LAN/Wi-Fi ESC/POS** (protokol RAW, biasanya TCP 9100) dipanggil oleh **server API**, bukan tablet.
  Alasan: satu antrean, satu pencatat status, tidak bergantung pada tablet yang kebetulan online.
- Byte ESC/POS dibuat di `packages/shared/src/escpos.ts` (murni, teruji): struk pelanggan, tiket dapur, halaman tes. 58 mm = 32 kolom, 80 mm = 48 kolom (otomatis; bisa ditimpa per printer, lihat "Jumlah kolom"). Teks dipaksa ASCII (diakritik dibuang, karakter lain `?`) agar aman di code page bawaan printer.
- Tabel `printers` (host/port/lebar kertas/fungsi RECEIPT atau KITCHEN + stasiun) dan `print_jobs` (byte snapshot, status, percobaan, galat) — migrasi `0004_printing`.
- Pekerjaan dibuat **setelah transaksi bisnis commit** (lewat event `kitchen.ticket.created` dan `payment.verified`). Kegagalan cetak tidak bisa membatalkan atau menghilangkan pembayaran.
- Indeks unik mencegah event ganda mencetak dua kali (`ticket_id+printer_id`, `payment_id+printer_id` untuk cetak otomatis).

## Status pekerjaan
`PENDING` (menunggu/mencoba lagi) → `PRINTING` → `SENT` atau `FAILED`.
Retry otomatis dengan backoff 2 dtk, 4, 8, … maks 60 dtk, hingga `PRINT_MAX_ATTEMPTS` (default 5), lalu `FAILED` dan terlihat di UI dengan tombol **Coba lagi** (diaudit).
Pekerjaan yang tertahan di `PRINTING` (proses mati) dikembalikan ke antrean saat API start.
> **`SENT` = seluruh byte terkirim ke printer. Printer ESC/POS tidak melaporkan apakah kertas keluar** (kertas habis, tutup terbuka, dll. tidak terdeteksi). Jika koneksi putus setelah byte terkirim tetapi sebelum ditutup, retry bisa mencetak dobel — risiko yang diterima demi tidak kehilangan struk.

## Aturan yang dipilih
- **Struk otomatis** dicetak setelah pembayaran terverifikasi ke **printer struk aktif pertama** (urut pembuatan). Tanpa printer struk aktif tidak ada yang dicetak; struk bisa dicetak ulang kemudian.
- **Tiket dapur** dicetak ke printer KITCHEN aktif yang dikaitkan ke stasiun tiket (termasuk tiket tambahan "TAMBAHAN #n"). Tanpa printer dapur, tidak ada cetak (KDS tetap jalur utama; printer = cadangan).
- **Cetak ulang struk**: izin `print.reprint` (Cashier, Supervisor, Manager, Owner — *keputusan saya, mohon konfirmasi*), wajib alasan, hanya order lunas, struk bertanda **SALINAN #n**, tercatat di `audit_logs`.
- **Anti-SSRF**: host printer harus IPv4 jaringan lokal (10.x, 172.16–31.x, 192.168.x). Loopback hanya di luar production.
- Konfigurasi printer: izin `printer.manage` (Manager/Owner).

## API
`GET/POST /printers`, `PATCH /printers/:id`, `GET /printers/stations`, `POST /printers/:id/test`,
`GET /print-jobs?orderId&status&limit`, `POST /print-jobs/receipt {orderId, reason}`, `POST /print-jobs/:id/retry`. Event WS: `print.job.changed`.

## Belum dikerjakan / batasan
- **Belum diuji dengan printer fisik apa pun.** Semua pengujian memakai printer tiruan (soket TCP). Model printer, code page, lebar kolom nyata, dan pemotong kertas harus dicoba pada perangkat sebenarnya; gunakan tombol **Cetak tes**.
- **USB** (printer yang dicolok ke tablet atau server) belum didukung. Bluetooth: lihat bagian di bawah.
- Tidak ada logo/QR di struk, tidak ada pilihan code page, tidak ada multi-printer struk per perangkat/kasir.
- Struk offline tidak ada: pembayaran memang online-only.

## Printer Bluetooth di tablet kasir (Fase 7b)
Hanya untuk **struk kasir** (bukan tiket dapur; dapur memakai KDS + printer LAN opsional). Hanya **Bluetooth Classic (SPP/RFCOMM)**; printer BLE-only belum didukung.

**Alur**
1. Pasangkan printer di Pengaturan Android > Bluetooth (PIN umumnya 0000/1234).
2. Manager/Owner login di tablet itu, buka **Printer** di POS, bagian "Printer Bluetooth (tablet ini)": *Cari printer yang sudah dipasangkan* > pilih > *Daftarkan di tablet ini*. Server mencatat printer `transport=BLUETOOTH` dengan `owner_device_id` = tablet pendaftar (migrasi `0011_bluetooth_printers`). *Tes langsung* mencetak halaman tes tanpa lewat server.
3. Pembayaran terverifikasi dari **tablet mana pun** membuat pekerjaan cetak di server seperti biasa. Worker server **tidak** mengirim pekerjaan Bluetooth; tablet pemilik mengambilnya (`POST /print-jobs/claim`, satu per satu, status `PRINTING`), mencetak lewat plugin native `BtPrinter`, lalu melapor (`POST /print-jobs/:id/result`).
4. Gagal -> antre ulang dengan backoff (2, 4, 8 dtk ...) hingga `PRINT_MAX_ATTEMPTS`, lalu `FAILED` + tombol **Coba lagi** (diaudit) seperti printer LAN. Cetak ulang struk dan cetak tes memakai jalur yang sama dan tetap diaudit.
5. Sewa 60 dtk: bila tablet mati/putus setelah mengambil pekerjaan tanpa melapor, pekerjaan kembali ke antrean (atau `FAILED` bila percobaan habis).

**Aturan dan batasan**
- Printer struk yang dipakai tetap "printer struk aktif pertama" (urut pembuatan). Jika ada printer LAN dan Bluetooth sekaligus, nonaktifkan salah satunya.
- Struk keluar hanya bila tablet pemilik **menyala, aplikasi terbuka, sudah login, dan terhubung ke server**. Jika tidak, pekerjaan menunggu (PENDING) dan tercetak saat tablet kembali. Pembayaran tidak pernah tertahan oleh printer.
- Satu printer = satu tablet. Memindahkan printer: *Lepas* di tablet lama (printer dinonaktifkan), daftarkan di tablet baru.
- Jaminan "terkirim" sama dengan LAN: byte terkirim penuh. Jika tablet berhasil mencetak tetapi gagal melapor ke server (jaringan putus), struk bisa tercetak dobel setelah sewa habis. Risiko yang diterima demi tidak kehilangan struk.
- Perangkat dikenali dari header `X-Device-Id` (UUID acak, dicek aktif di server). Ini bukan rahasia kriptografis; pengambilan pekerjaan tetap butuh login valid.
- Izin Android: `BLUETOOTH_CONNECT` (Android 12+), diminta saat dipakai pertama; tidak memakai lokasi.

**Yang diuji:** API (antrean, kepemilikan perangkat, backoff, sewa, constraint DB), logika agen (unit test), e2e UI dengan plugin **ditiru** (`scripts/e2e-bluetooth.cjs`), kompilasi plugin Java dan izin pada APK. **Belum diuji dengan printer Bluetooth asli**: pairing, izin runtime, jangkauan, kecepatan kirim (jeda antar-chunk 20 ms mungkin perlu disetel), pemotong kertas, dan code page.

## Jumlah kolom per printer (migrasi `0012_printer_columns`)
Printer 80 mm tidak selalu mencetak 48 karakter per baris; ada model dengan kepala cetak 384 dot (sekitar 32 kolom pada font standar). Kolom `printers.columns` (20–64, kosong = otomatis dari lebar kertas) menimpa nilai otomatis untuk **struk, tiket dapur, dan halaman tes**.
- Atur dari POS (**Printer > Kolom**) atau admin (**Ubah**), izin `printer.manage`, diaudit (`printer.updated`). Tombol **Otomatis** / kosongkan = kembali ke nilai bawaan.
- **Kalibrasi:** cetak tes (atau *Tes langsung* untuk Bluetooth). Halaman tes memuat penggaris `1234567890...` selebar kolom yang sedang dipakai. Penggaris pecah jadi dua baris -> kolom terlalu besar, kecilkan. Penggaris berhenti jauh sebelum tepi kertas -> besarkan. Lalu cetak ulang sampai satu baris penuh pas.
- Kolom hanya mengatur pemotongan teks; ukuran font printer tidak diubah.
- Pekerjaan yang sudah antre memakai byte lama (snapshot saat dibuat); pengaturan baru berlaku untuk pekerjaan berikutnya.

## Logo di struk dan PDF
- **Struk pelanggan dan halaman tes** mencetak logo Santiga Seafood Abeng sebagai bitmap ESC/POS (`GS v 0`, dikirim per 96 baris). Ukuran 360 titik (58 mm) / 480 titik (80 mm); data di `packages/shared/src/logo.ts`. Tiket dapur tidak memakai logo.
- **Belum diuji pada printer fisik.** Gunakan tombol "Tes cetak" (memuat logo) pada tiap printer sebelum dipakai. Bila logo tidak keluar atau muncul karakter acak, matikan: Admin → Printer → Ubah → hilangkan centang "Cetak logo" (kolom `printers.print_logo`, migrasi 0025). Struk tetap tercetak tanpa logo.
- **PDF laporan** menampilkan logo di kanan atas setiap laporan (`reports/report-logo.ts`), diuji lewat render nyata.
- Mengganti logo: ganti `apps/*/public/logo.png`, lalu bangun ulang bitmap `logo.ts` dan `report-logo.ts` (skrip pembuatnya ada di riwayat commit logo).

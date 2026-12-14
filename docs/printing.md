# Printer & Struk (Fase 7)

## Arsitektur
- **Printer LAN/Wi-Fi ESC/POS** (protokol RAW, biasanya TCP 9100) dipanggil oleh **server API**, bukan tablet.
  Alasan: satu antrean, satu pencatat status, tidak bergantung pada tablet yang kebetulan online.
- Byte ESC/POS dibuat di `packages/shared/src/escpos.ts` (murni, teruji): struk pelanggan, tiket dapur, halaman tes. 58 mm = 32 kolom, 80 mm = 48 kolom. Teks dipaksa ASCII (diakritik dibuang, karakter lain `?`) agar aman di code page bawaan printer.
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
- **Bluetooth/USB** (printer yang terpasang ke tablet) belum didukung; butuh plugin Capacitor di tablet (bagian dari pekerjaan APK).
- Tidak ada logo/QR di struk, tidak ada pilihan code page, tidak ada multi-printer struk per perangkat/kasir.
- Struk offline tidak ada: pembayaran memang online-only.

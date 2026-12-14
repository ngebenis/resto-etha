# Hardening (Fase 10) — hasil uji

Semua angka di bawah dihasilkan di lingkungan pengembangan (satu container Linux, PostgreSQL 16 lokal, API Node langsung — **bukan** perangkat/server restoran dan bukan Docker). Perlakukan sebagai perbandingan relatif, bukan jaminan.

## Uji performa (`scripts/perf-seed.cjs`, `scripts/perf-test.cjs`)
Data: 30.000 order lunas, 90.000 item, 30.000 pembayaran, tersebar 180 hari (jauh lebih besar dari beberapa bulan operasional restoran 17 meja). Dibuat di DB terpisah.

| Endpoint | p50 | p95 |
|---|---|---|
| `/tables`, `/tables/layout`, `/menu/catalog`, `/kitchen/tickets` | 2–3 ms | 3–10 ms |
| laporan dashboard / penjualan 90 hari / pembayaran / kasir | 30–41 ms | 40–53 ms |
| laporan produk (per produk / per kategori, 90 hari) | 91–120 ms | 125–132 ms |
| laporan batal, pengeluaran, shift, stok | 3–11 ms | 6–17 ms |

Beban bersamaan 15 detik (3 klien polling operasional + 1 manager berganti-ganti laporan): 10.476 request operasional, p95 7 ms, maks 84 ms; 360 request laporan, p95 127 ms; **0 galat**. Lulus ambang (operasional p95 < 150 ms, laporan < 1500 ms).

**Tidak diuji:** throughput *tulis* (membuat order/pembayaran bersamaan), WebSocket dengan banyak klien, kinerja di tablet/Wi-Fi nyata, DB jauh lebih besar dari di atas. Indeks tambahan untuk laporan sudah ada (migrasi 0006).

## Backup & restore (drill pada DB 30.000 order)
| Skenario | Hasil |
|---|---|
| Backup biasa (6,2 MB, 0,6 dtk) → restore ke DB sementara → bandingkan 49 tabel + total uang + trigger | `RESTORE OK` |
| Backup terenkripsi (AES-256) → dekripsi + restore | `RESTORE OK` |
| Passphrase salah | gagal (exit 1), tanpa file sementara tertinggal |
| File backup terpotong/rusak | gagal (exit 1) |
| Data sumber diubah (+Rp1 pada satu order) setelah backup | terdeteksi `BEDA`, `RESTORE GAGAL` |

Drill ini menemukan dua kelemahan yang diperbaiki: skrip lama hanya membandingkan 7 tabel, dan file hasil dekripsi sementara bisa tertinggal bila passphrase salah.
**Belum diuji:** restore pada server restoran nyata, restore ke PostgreSQL versi lain, layanan `backup` di Docker Compose, salinan ke host lain.

## Keamanan
Lihat `docs/security.md`. Ringkas: 8 temuan diperbaiki, 8 risiko tersisa (terutama tanpa TLS di LAN).

## Yang masih diperlukan sebelum "siap operasional" (CLAUDE.md §18)
- UAT oleh kasir/dapur/manager sungguhan dan konfirmasi SOP (`docs/sop.md`) oleh owner.
- Uji offline di tablet Android nyata (APK Capacitor belum ada) dan uji printer fisik.
- `docker compose up` di server sebenarnya + restore drill di sana + rollback.
- TLS/reverse proxy di LAN, salinan backup ke host lain.
- Keputusan owner yang masih terbuka: pemakaian stok/resep, batas persetujuan pengeluaran, persetujuan tutup shift, pajak/service charge, menu & harga final.

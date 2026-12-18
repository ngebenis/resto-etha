# Deployment (Docker Compose, server lokal)

Terakhir diuji: build semua image, `up`, seed, akses lewat browser, backup (biasa dan terenkripsi), restore, restart, dan penolakan konfigurasi lemah.
**Belum diuji di server restoran sebenarnya, di jaringan/perangkat nyata, dan tanpa internet sama sekali** (build pertama butuh internet untuk menarik image dan paket npm).

## Persyaratan server
Docker Engine + plugin Compose v2, ±3 GB disk untuk image, RAM ≥ 2 GB. IP server di LAN sebaiknya tetap (reservasi DHCP).

## Pembagian perangkat (rekomendasi)
| Perangkat | Menjalankan |
|---|---|
| Mini PC (server, nyala terus) | Docker Compose: `api`, `postgres`, `admin`, `kds`, reverse proxy, backup terjadwal. Satu-satunya tempat data utama. |
| Tablet kasir (APK, 1–2 unit) | POS + IndexedDB. Printer Bluetooth hanya di tablet kasir. |
| Tablet dapur | KDS lewat browser (Chrome layar penuh). |
| Laptop/HP owner | Admin lewat browser ke alamat mini PC. |

Mini PC: 4 core, RAM 8 GB, SSD ≥256 GB, Ubuntu Server LTS, **kabel LAN** dan IP statis (atau DHCP reservation), **UPS** (mati listrik mendadak adalah risiko terbesar PostgreSQL), backup harian ke media berbeda lalu uji restore. Jangan buka PostgreSQL ke luar; cukup port API/admin/KDS di LAN.
Tablet: Android 10+, RAM ≥3 GB, layar ±10 inci, matikan penghemat baterai untuk aplikasi POS, charger terpasang, mode kiosk/pin layar. Kualitas Wi-Fi (router dekat kasir dan dapur) lebih menentukan daripada harga tablet.

## Pasang
```bash
cd deploy
cp .env.example .env        # isi SEMUA nilai change_me
docker compose up -d --build
docker compose run --rm api node dist/db/cli.js seed   # sekali
```
- Buat rahasia: `openssl rand -base64 36` (dua nilai berbeda untuk `JWT_ACCESS_SECRET` dan `JWT_REFRESH_SECRET`; minimal 32 karakter).
- `CORS_ORIGINS` = alamat POS/KDS/Admin yang dipakai browser, mis. `http://192.168.1.10:8080,http://192.168.1.10:8081,http://192.168.1.10:8082`. Untuk APK tablet tambahkan `http://localhost` (lihat `docs/android.md`).
- API menjalankan migrasi otomatis saat start. Seed production hanya membuat 38 slot meja (docs/floor-plan.md), area, stasiun, role, satuan, dan user `owner` (tanpa user demo) dan memasang **menu resmi Santiga Seafood Abeng** (89 produk, `apps/api/src/db/menu-official.ts`). Kepiting (8 varian) dibuat berharga 0 dan "Habis": isi harga pasar dan tandai Tersedia di Admin saat ada.
- Login pertama: `owner` + `SEED_OWNER_PASSWORD`, lalu ganti password.

## Layanan dan port
| Layanan | Port host | Catatan |
|---|---|---|
| `api` | 3000 | `/api/v1/health`; Swagger mati di production |
| `pos` | 8080 | tablet kasir |
| `kds` | 8081 | layar dapur |
| `admin` | 8082 | batasi di firewall ke jaringan admin |
| `postgres` | tidak dipublikasikan | hanya jaringan internal compose |
| `backup` | - | `pg_dump` terjadwal ke `deploy/backups/`, diverifikasi setelah dibuat |

Log tiap container dirotasi (maks 5 × 10 MB). Backup berjalan tiap `BACKUP_INTERVAL_SECONDS` (default 86400) dan menyimpan `BACKUP_RETENTION_DAYS` hari (default 14). Isi `BACKUP_ENCRYPT_PASSPHRASE` untuk enkripsi AES-256 dan **simpan frasa di tempat terpisah**: tanpa frasa, backup tidak bisa dibuka.
**Salin `deploy/backups/` secara berkala ke media atau host lain.** Backup di server yang sama tidak melindungi dari kerusakan server.

## Restore (uji berkala)
`scripts/restore.sh <file> <nama_db_baru>` memulihkan ke database **baru** dan menolak menimpa database yang ada. Dari host Docker:
```bash
cd deploy
docker compose run --rm -T -v "$(pwd)/../scripts/restore.sh:/restore.sh:ro" --entrypoint bash \
  -e BACKUP_ENCRYPT_PASSPHRASE='frasa-anda' backup /restore.sh /backups/resto_etha-XXXX.dump.enc resto_restore
docker compose exec postgres psql -U "$POSTGRES_USER" -d resto_restore -c 'select count(*) from orders'
```
Untuk benar-benar memakai hasil restore: hentikan `api`, arahkan `POSTGRES_DB` ke database hasil restore atau ganti nama database lama, lalu jalankan `api` kembali. Lakukan ini hanya setelah memeriksa isinya.

## Upgrade dan rollback
```bash
git pull && cd deploy && docker compose build && docker compose up -d     # migrasi baru otomatis
```
### Menerapkan denah 38 slot dan menu resmi pada database yang sudah berjalan
Seed hanya mengisi database kosong, jadi database lama (17 meja + menu contoh) perlu dua perintah sekali jalan. Selesaikan/batalkan semua order terbuka dulu (denah menolak jika ada order aktif), lalu backup:
```bash
docker compose exec backup bash /backup.sh
docker compose run --rm api node dist/db/cli.js apply-layout --yes   # meja 1-17 -> 38 slot berlabel (docs/floor-plan.md)
docker compose run --rm api node dist/db/cli.js apply-menu --yes     # pasang menu resmi, nonaktifkan menu contoh/demo
```
`apply-menu` aman diulang: produk contoh yang namanya sama menjadi produk resmi, produk contoh lain dinonaktifkan (tidak dihapus; riwayat order tetap utuh), harga yang sudah diubah owner di Admin dan produk buatan owner tidak ditimpa. Muat ulang POS/Admin setelahnya. Di mesin development: `npm run db:apply-layout -- --yes` dan `npm run db:apply-menu -- --yes`.

Sebelum upgrade: jalankan backup manual (`docker compose exec backup bash /backup.sh`) dan simpan salinannya di luar server. Rollback kode = checkout versi sebelumnya + build; rollback skema memakai file `.down.sql` hanya bila tidak ada data baru (beberapa migrasi menolak rollback bila sudah ada data, sengaja). Jika ragu, pulihkan dari backup ke database baru.

## Temuan dari uji deployment
- Servis backup lama memasang paket (`apk add`) saat start, sehingga gagal berulang tanpa internet. Sekarang memakai image `postgres:16` (Debian) yang sudah membawa `bash`/`openssl`/`pg_dump`, tanpa instalasi saat jalan.
- Docker Compose tidak punya rotasi log bawaan; sudah ditambahkan.
- Penolakan konfigurasi production (secret < 32 karakter, `CORS_ORIGINS=*`) terbukti menghentikan container.

## Belum
TLS/HTTPS di LAN (pilihan sertifikat belum diputuskan), reverse proxy tunggal, pemantauan disk/service, uji upgrade antar versi pada data nyata, dan pengujian tanpa internet dari awal (image harus sudah ada di server).

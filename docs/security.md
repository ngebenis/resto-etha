# Tinjauan Keamanan (Fase 10)

Ini tinjauan internal oleh pengembang, **bukan audit/pentest independen**. Hasil diuji otomatis di `apps/api/test/security.spec.ts` dan `admin.spec.ts`.

## Temuan dan perbaikan

| # | Temuan | Perbaikan |
|---|---|---|
| 1 | Perangkat yang dinonaktifkan masih bisa memakai token akses lama sampai kedaluwarsa (hingga 12 jam), dan refresh tetap berhasil | Guard menolak `DEVICE_REVOKED` pada setiap request, refresh ditolak, refresh token perangkat dicabut |
| 2 | Tidak ada cara mengganti/reset password, menonaktifkan pengguna, atau mencabut perangkat | `POST /auth/change-password`, `GET /users`, `POST /users/:id/reset-password|deactivate|activate`, `GET /devices`, `POST /devices/:id/revoke|restore` (izin `user.manage` / `device.manage`, diaudit). Ganti/reset password mencabut semua sesi. Tidak bisa menonaktifkan diri sendiri atau admin terakhir |
| 3 | `POST /payments` mengecek izin setelah membaca order (404 vs 403 membedakan order yang ada) | Izin dicek paling awal |
| 4 | Swagger terbuka di production | Mati default di production (`SWAGGER_ENABLED=true` untuk menyalakan) |
| 5 | Tanpa header keamanan; respons API bisa di-cache | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Cache-Control: no-store` pada `/api/v1`; `X-Powered-By` dimatikan |
| 6 | Secret JWT production hanya dicek "bukan default" | Wajib ≥ 32 karakter dan access ≠ refresh |
| 7 | Rate limit login memakai IP proxy bila di belakang reverse proxy | `TRUST_PROXY=<jumlah hop>` |
| 8 | `.gitignore` tidak mengecualikan file backup | `backups/`, `*.dump`, `*.dump.enc` ditambahkan |

## Yang diperiksa dan dinyatakan baik

- Setiap route non-publik menjawab 401 tanpa token (diuji untuk **semua** route yang terdaftar); hanya 4 route publik (login, refresh, logout, health). Route tanpa izin eksplisit didaftar di tes — route baru tanpa izin membuat tes gagal.
- Token palsu, kedaluwarsa, `alg: none` ditolak.
- Login tidak membedakan user tak ada vs password salah; ada kunci akun (5 gagal / 5 menit) dan rate limit per IP; bcrypt untuk password; refresh token berotasi dan pemakaian ulang mencabut seluruh sesi pengguna.
- Query memakai parameter (tidak ada penyusunan SQL dari input); payload injeksi pada filter dan body diuji tanpa 500 dan tanpa kerusakan data.
- Validasi DTO dengan `whitelist + forbidNonWhitelisted`; galat tidak membocorkan stack trace.
- Audit log dan respons tidak memuat password, hash, atau token (diuji).
- CORS hanya origin terdaftar; production menolak `*`.
- `npm audit --omit=dev`: 0 kerentanan (dijalankan saat ini; jalankan ulang berkala).
- Tidak ada secret di repositori (pencarian pola pada file terlacak git).

## Risiko yang tersisa (belum diatasi)

1. **HTTP tanpa TLS di LAN** — kredensial dan token terlihat bagi yang bisa menyadap Wi-Fi. Pasang reverse proxy + sertifikat internal sebelum operasional; pakai Wi-Fi ber-WPA2/3 dan terpisah dari jaringan tamu.
2. **Rate limit login di memori** per proses; hilang saat API restart. Kunci akun (di database) tetap berlaku.
3. **Token akses 12 jam** tidak bisa dicabut satu per satu (hanya lewat nonaktifkan pengguna/perangkat). Turunkan `ACCESS_TTL_SEC` bila perlu.
4. **Password sementara hasil reset** dikirim manual oleh admin; belum ada paksa-ganti saat login pertama dan belum ada alur reset mandiri.
5. **Peran/izin** belum bisa diubah lewat UI/API (hanya seed); belum ada manajemen pengguna di UI (hanya API).
6. **Backup di host yang sama** secara default; salinan ke media/host lain belum diotomasi.
7. Docker Compose belum pernah dijalankan; header/proxy di lapisan nginx (`Dockerfile.web`) belum ditinjau.
8. Tidak ada pemindaian dependensi/otomatis di CI dan tidak ada pentest.

## Rotasi secret dan pencabutan akses

- **Rotasi JWT secret:** ganti `JWT_ACCESS_SECRET` dan/atau `JWT_REFRESH_SECRET`, restart API. Semua token akses (dan, bila refresh secret dipakai, sesi) menjadi tidak valid → semua perangkat login ulang. Lakukan di luar jam ramai; pesanan offline di tablet tetap tersimpan dan tersinkron setelah login.
- **Perangkat hilang/dicuri:** `POST /devices/:id/revoke` (efek seketika), lalu nonaktifkan atau reset password pengguna yang login di sana.
- **Karyawan keluar:** `POST /users/:id/deactivate` (efek seketika, sesi dicabut).
- **Dugaan password bocor:** reset password pengguna (sesi dicabut), periksa `audit_logs` (`auth.login`).
- **Password database / passphrase backup:** ganti di `.env`, ubah password di PostgreSQL (`ALTER USER`), restart. Backup lama tetap butuh passphrase lamanya — simpan.

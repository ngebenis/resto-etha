# Operasional

## Deploy (server lokal)
```bash
cd deploy && cp .env.example .env     # isi semua nilai change_me
docker compose up -d --build
docker compose run --rm api node dist/db/cli.js seed   # sekali; membuat user owner dari SEED_OWNER_PASSWORD
```
> Compose **belum diuji** di lingkungan pengembangan. Uji pada server sebenarnya sebelum dipakai. Jalur non-Docker
> (`node dist/db/cli.js up && node dist/main.js` dengan `NODE_ENV=production`) sudah diuji.

- PostgreSQL tidak dipublikasikan ke host. API 3000, POS 8080, KDS 8081 — batasi di firewall ke LAN.
- Production menolak start bila `JWT_*_SECRET` default atau `CORS_ORIGINS=*`.
- Seed production tidak membuat user/menu demo. Set `SEED_OWNER_PASSWORD`, login, lalu **ganti password**.
- HTTPS di LAN belum dikonfigurasi (pasang reverse proxy + sertifikat internal bila dibutuhkan; risiko HTTP: kredensial terlihat di LAN).

## Backup & restore
```bash
PGHOST=... PGUSER=... PGPASSWORD=... PGDATABASE=resto_etha BACKUP_DIR=/mnt/backup scripts/backup.sh
scripts/restore-test.sh /mnt/backup/resto_etha-<stamp>.dump      # restore ke DB sementara + cocokkan jumlah baris
```
`backup.sh` memverifikasi isi dump (`pg_restore --list` memuat tabel inti), mengenkripsi bila `BACKUP_ENCRYPT_PASSPHRASE` diisi,
dan menghapus backup lebih tua dari `BACKUP_RETENTION_DAYS`. **Salin folder backup ke media/host lain secara berkala**
(belum diotomasi). Jalankan `restore-test.sh` berkala — backup yang tak pernah diuji restore dianggap belum ada.

## Reset database development
`npm run db:reset` (ditolak bila `NODE_ENV=production`). Rollback migrasi terakhir: `npm run db:rollback -w @resto/api`.

## Upgrade / rollback
1. Backup. 2. `git pull` + `docker compose up -d --build` (migrasi jalan otomatis). 3. Rollback: kembalikan image lama dan
restore backup bila migrasi sudah mengubah skema (migrasi `down` hanya untuk development).

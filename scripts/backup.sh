#!/usr/bin/env bash
# Backup PostgreSQL (format custom, terkompresi) + verifikasi isi file + retensi.
# Env: PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE, BACKUP_DIR (default ./backups), BACKUP_RETENTION_DAYS (default 14),
#      BACKUP_ENCRYPT_PASSPHRASE (opsional: enkripsi AES-256 dengan openssl).
set -euo pipefail
DIR="${BACKUP_DIR:-./backups}"; KEEP="${BACKUP_RETENTION_DAYS:-14}"
mkdir -p "$DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$DIR/resto_etha-$STAMP.dump"
pg_dump --format=custom --no-owner --file="$OUT" "${PGDATABASE:-resto_etha}"
# Verifikasi: file harus bisa dibaca pg_restore dan memuat tabel inti. Perintah selesai != backup valid.
LIST="$(pg_restore --list "$OUT")"
for t in orders payments audit_logs dining_tables; do
  grep -q "TABLE public $t " <<<"$LIST" || { echo "BACKUP TIDAK VALID: tabel $t tidak ada di $OUT" >&2; rm -f "$OUT"; exit 1; }
done
if [ -n "${BACKUP_ENCRYPT_PASSPHRASE:-}" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_ENCRYPT_PASSPHRASE -in "$OUT" -out "$OUT.enc" && rm -f "$OUT"
  OUT="$OUT.enc"
fi
find "$DIR" -name 'resto_etha-*' -mtime +"$KEEP" -delete
echo "OK $OUT ($(du -h "$OUT" | cut -f1))"

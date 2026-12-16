#!/usr/bin/env bash
# Pulihkan backup ke database BARU (tidak menimpa database aktif). Contoh di server Docker:
#   cd deploy && docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" resto_restore' \
#     && docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d resto_restore --no-owner' < backups/resto_etha-XXXX.dump
# Skrip ini melakukan hal yang sama lewat psql/pg_restore lokal. Env: PGHOST PGPORT PGUSER PGPASSWORD, BACKUP_ENCRYPT_PASSPHRASE (bila .enc).
# Pemakaian: scripts/restore.sh <file.dump|file.dump.enc> <nama_db_baru>
set -euo pipefail
FILE="${1:?pemakaian: restore.sh <file> <nama_db_baru>}"; DB="${2:?nama database baru wajib}"
[ -f "$FILE" ] || { echo "File tidak ditemukan: $FILE" >&2; exit 1; }
if [ "$(psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB'" postgres)" = "1" ]; then
  echo "Database $DB sudah ada. Skrip ini menolak menimpa; pilih nama lain atau hapus manual setelah yakin." >&2; exit 1
fi
SRC="$FILE"; TMP=""
if [[ "$FILE" == *.enc ]]; then
  : "${BACKUP_ENCRYPT_PASSPHRASE:?set BACKUP_ENCRYPT_PASSPHRASE untuk file .enc}"
  TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
  openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_ENCRYPT_PASSPHRASE -in "$FILE" -out "$TMP"; SRC="$TMP"
fi
createdb "$DB"
pg_restore --no-owner -d "$DB" "$SRC"
echo "Dipulihkan ke database $DB. Periksa isinya, lalu arahkan DATABASE_URL ke sana bila ingin dipakai."

#!/usr/bin/env bash
# Uji restore ke database SEMENTARA (tidak menyentuh database utama) lalu bandingkan jumlah baris tabel inti.
# Pemakaian: scripts/restore-test.sh <file.dump> [nama_db_sumber]
set -euo pipefail
FILE="$1"; SRC="${2:-${PGDATABASE:-resto_etha}}"; TMP="restore_test_$$"
createdb "$TMP"; trap 'dropdb --if-exists "$TMP"' EXIT
pg_restore --no-owner --dbname="$TMP" "$FILE"
for t in stores users orders order_items payments audit_logs dining_tables; do
  a="$(psql -Atc "select count(*) from $t" "$SRC")"; b="$(psql -Atc "select count(*) from $t" "$TMP")"
  [ "$a" = "$b" ] && echo "  $t: $b baris (sama dengan sumber)" || { echo "  $t: SUMBER=$a RESTORE=$b  <-- BEDA" >&2; exit 1; }
done
echo "RESTORE OK"

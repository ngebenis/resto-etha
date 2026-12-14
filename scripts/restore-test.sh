#!/usr/bin/env bash
# Uji restore ke database SEMENTARA (tidak menyentuh database utama), lalu bandingkan:
#  - jumlah baris SEMUA tabel di schema public,
#  - total uang (orders.total, payments.amount, expenses.amount, refunds.amount) dan jumlah migrasi.
# Pemakaian: scripts/restore-test.sh <file.dump|file.dump.enc> [nama_db_sumber]   (file .enc butuh BACKUP_ENCRYPT_PASSPHRASE)
set -euo pipefail
FILE="$1"; SRC="${2:-${PGDATABASE:-resto_etha}}"; TMP="restore_test_$$"; PLAIN="$FILE"; CLEAN=""
TMPDB_CREATED=""
cleanup() { [ -n "$TMPDB_CREATED" ] && dropdb --if-exists "$TMP"; [ -n "$CLEAN" ] && rm -f "$CLEAN"; return 0; }
trap cleanup EXIT
if [[ "$FILE" == *.enc ]]; then
  : "${BACKUP_ENCRYPT_PASSPHRASE:?file terenkripsi: set BACKUP_ENCRYPT_PASSPHRASE}"
  PLAIN="$(mktemp)"; CLEAN="$PLAIN"
  openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_ENCRYPT_PASSPHRASE -in "$FILE" -out "$PLAIN"
fi
createdb "$TMP"; TMPDB_CREATED=1
pg_restore --no-owner --exit-on-error --dbname="$TMP" "$PLAIN"
q() { psql -Atc "$1" "$2"; }
FAIL=0; N=0
for t in $(q "select tablename from pg_tables where schemaname='public' order by 1" "$SRC"); do
  a="$(q "select count(*) from \"$t\"" "$SRC")"; b="$(q "select count(*) from \"$t\"" "$TMP")"; N=$((N+1))
  [ "$a" = "$b" ] || { echo "  $t: SUMBER=$a RESTORE=$b  <-- BEDA" >&2; FAIL=1; }
done
echo "  $N tabel dibandingkan jumlah barisnya"
for expr in "select coalesce(sum(total),0) from orders" "select coalesce(sum(amount),0) from payments" "select coalesce(sum(amount),0) from expenses" "select coalesce(sum(amount),0) from refunds"; do
  a="$(q "$expr" "$SRC")"; b="$(q "$expr" "$TMP")"
  [ "$a" = "$b" ] && echo "  $expr = $b (sama)" || { echo "  $expr: SUMBER=$a RESTORE=$b  <-- BEDA" >&2; FAIL=1; }
done
# Jebakan: trigger append-only stok & constraint harus ikut ter-restore.
t="$(q "select count(*) from pg_trigger where not tgisinternal" "$SRC")"; r="$(q "select count(*) from pg_trigger where not tgisinternal" "$TMP")"
[ "$t" = "$r" ] && echo "  trigger: $r (sama)" || { echo "  trigger: SUMBER=$t RESTORE=$r <-- BEDA" >&2; FAIL=1; }
[ "$FAIL" = 0 ] && echo "RESTORE OK" || { echo "RESTORE GAGAL" >&2; exit 1; }

#!/bin/sh
# Logical backup + restore verification. Usage: ./ops/backup.sh   (needs docker compose and a running postgres)
set -eu
mkdir -p backups; f="backups/streamsphere-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$f"
echo "wrote $f ($(wc -c < "$f") bytes)"
# Restore check: load into a throw-away database and compare row counts. A backup that was never restored is not a backup.
docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists restore_check && createdb -U "$POSTGRES_USER" restore_check'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d restore_check --no-owner' < "$f"
for t in users content subscriptions playback_sessions; do
  a=$(docker compose exec -T postgres sh -c "psql -U \$POSTGRES_USER -d \$POSTGRES_DB -tAc 'SELECT count(*) FROM $t'")
  b=$(docker compose exec -T postgres sh -c "psql -U \$POSTGRES_USER -d restore_check -tAc 'SELECT count(*) FROM $t'")
  [ "$a" = "$b" ] && echo "ok   $t $a" || { echo "MISMATCH $t live=$a restored=$b"; exit 1; }
done
docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" restore_check'
echo "restore verified"

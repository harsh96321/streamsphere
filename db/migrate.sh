#!/bin/sh
# Applies db/migrations/*.sql in order, once each, each in its own transaction, and records them in schema_migrations.
# SEED_DEMO=1 also loads synthetic demo titles from db/seeds/. Usage: PGHOST/PGUSER/PGPASSWORD/PGDATABASE in env.
set -eu
DIR="${MIGRATIONS_DIR:-/migrations}"; SEEDS="${SEEDS_DIR:-/seeds}"
psql -v ON_ERROR_STOP=1 -q -c "CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in "$DIR"/*.sql; do
  name=$(basename "$f")
  if [ "$(psql -tA -c "SELECT 1 FROM schema_migrations WHERE filename = '$name'")" = "1" ]; then echo "skip   $name"; continue; fi
  echo "apply  $name"
  psql -v ON_ERROR_STOP=1 -q --single-transaction -f "$f" -c "INSERT INTO schema_migrations (filename) VALUES ('$name')"
done
if [ "${SEED_DEMO:-0}" = "1" ] && [ "$(psql -tA -c "SELECT count(*) FROM content")" = "0" ]; then
  echo "seed   demo_content.sql"; psql -v ON_ERROR_STOP=1 -q --single-transaction -f "$SEEDS/demo_content.sql"
fi
echo "migrations complete"

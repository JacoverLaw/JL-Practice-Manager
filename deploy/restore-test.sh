#!/bin/bash
# Proves a backup can be restored. It restores into a throwaway Postgres
# container (never the live database), then compares the row count of every
# table with the live database. The container is removed afterwards.
#
# Usage: AGE_KEY_FILE=~/jlpm-backup.key ./restore-test.sh [backup-file]
# With no file it tests the newest backup. Run it straight after backup.sh so
# that work done since the backup does not show up as a difference.
set -euo pipefail

cd "$(dirname "$0")"
export PATH="$HOME/.docker/bin:$HOME/.orbstack/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
BACKUP_DIR="${BACKUP_DIR:-$HOME/jlpm-backups}"
: "${AGE_KEY_FILE:?set AGE_KEY_FILE to your age private key file}"

file="${1:-$(ls -t "$BACKUP_DIR"/jlpm-*.dump.age | head -n 1)}"
echo "Testing $file"

scratch="jlpm-restore-test-$$"
cleanup() { docker rm -f "$scratch" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --rm --name "$scratch" -e POSTGRES_USER=jlpm -e POSTGRES_PASSWORD=scratch \
  -e POSTGRES_DB=jlpm_restore postgres:17 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$scratch" pg_isready -U jlpm -d jlpm_restore >/dev/null 2>&1 && break
  sleep 1
done
sleep 2

age -d -i "$AGE_KEY_FILE" "$file" | docker exec -i "$scratch" pg_restore -U jlpm -d jlpm_restore --no-owner --exit-on-error

# One "schema.table count" line per table.
count_sql="select string_agg(format('select %L, count(*) from %I.%I', schemaname||'.'||tablename, schemaname, tablename), ' union all ' order by schemaname, tablename) from pg_tables where schemaname not in ('pg_catalog','information_schema')"
counts() {
  local sql
  sql=$("$@" psql -U jlpm -Atc "$count_sql")
  "$@" psql -U jlpm -AtF' ' -c "$sql order by 1"
}
live=$(counts docker compose -p deploy -f compose.yml exec -T db env PGDATABASE=jlpm)
restored=$(counts docker exec -i "$scratch" env PGDATABASE=jlpm_restore)

tables=$(printf '%s\n' "$restored" | wc -l | tr -d ' ')
rows=$(printf '%s\n' "$restored" | awk '{s+=$2} END {print s}')
if [ "$live" = "$restored" ]; then
  echo "Restore test passed: $tables tables, $rows rows, every count matches the live database"
else
  echo "Restore finished, but some counts differ from the live database (live < > restored):"
  diff <(printf '%s\n' "$live") <(printf '%s\n' "$restored") || true
  echo "Changes made since the backup was taken explain small differences. Otherwise, investigate."
  exit 1
fi

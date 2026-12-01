#!/bin/sh
# Proves the latest backup can be restored, into a scratch database that is
# dropped afterwards. Usage: AGE_KEY_FILE=~/jlpm-backup.key ./restore-test.sh
set -eu

cd "$(dirname "$0")"
BACKUP_DIR="${BACKUP_DIR:-$HOME/jlpm-backups}"
: "${AGE_KEY_FILE:?set AGE_KEY_FILE to your age private key file}"

latest=$(ls -t "$BACKUP_DIR"/jlpm-*.dump.age | head -n 1)
echo "Testing $latest"

dc="docker compose -f compose.yml exec -T db"
$dc psql -U jlpm -d postgres -c "drop database if exists jlpm_restore_test" -c "create database jlpm_restore_test"
age -d -i "$AGE_KEY_FILE" "$latest" | $dc pg_restore -U jlpm -d jlpm_restore_test --no-owner
$dc psql -U jlpm -d jlpm_restore_test -c "select count(*) as users from users" -c "select count(*) as audit_entries from audit_log"
$dc psql -U jlpm -d postgres -c "drop database jlpm_restore_test"
echo "Restore test passed"

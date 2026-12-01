#!/bin/sh
# Nightly encrypted database backup. See docs/DEPLOY.md for setup.
# Requires: docker, age, and (for off-site copies) rclone.
set -eu

cd "$(dirname "$0")"
. ./.env

: "${AGE_RECIPIENT:?set AGE_RECIPIENT in deploy/.env}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/jlpm-backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
mkdir -p "$BACKUP_DIR"

stamp=$(date +%Y%m%d-%H%M%S)
out="$BACKUP_DIR/jlpm-$stamp.dump.age"

# The dump is encrypted before it touches disk.
docker compose -f compose.yml exec -T db pg_dump -U jlpm -Fc jlpm | age -r "$AGE_RECIPIENT" -o "$out.partial"
mv "$out.partial" "$out"

if [ -n "${RCLONE_DEST:-}" ]; then
  rclone copy "$out" "$RCLONE_DEST"
fi

# Local copies older than KEEP_DAYS are pruned; off-site retention is set on the bucket.
find "$BACKUP_DIR" -name 'jlpm-*.dump.age' -mtime +"$KEEP_DAYS" -exec rm {} +
echo "Backup written: $out"

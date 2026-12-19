#!/bin/bash
# Nightly encrypted database backup. See docs/DEPLOY.md for setup.
# Requires: docker, age, and (for off-site copies) rclone.
# Exits non-zero, and shows a macOS notification, if any step fails.
set -euo pipefail

cd "$(dirname "$0")"
# launchd starts jobs with a bare PATH. Add where Docker Desktop, OrbStack and
# Homebrew put their tools, so the scheduled run finds docker, age and rclone.
export PATH="$HOME/.docker/bin:$HOME/.orbstack/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
umask 077

notify_failure() {
  [ -n "${out:-}" ] && rm -f "$out.partial"
  echo "Backup FAILED at $(date '+%Y-%m-%d %H:%M:%S')" >&2
  osascript -e 'display notification "The nightly database backup failed. See ~/Library/Logs/jlpm-backup.log" with title "JL Practice Manager"' >/dev/null 2>&1 || true
}
trap notify_failure ERR

. ./.env

: "${AGE_RECIPIENT:?set AGE_RECIPIENT in deploy/.env}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/jlpm-backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
mkdir -p "$BACKUP_DIR"

for tool in docker age; do
  command -v "$tool" >/dev/null || { echo "$tool not found on PATH" >&2; false; }
done

stamp=$(date +%Y%m%d-%H%M%S)
out="$BACKUP_DIR/jlpm-$stamp.dump.age"

# The dump is encrypted before it touches disk. pipefail makes a failed
# pg_dump fail the backup instead of leaving an empty encrypted file.
docker compose -p deploy -f compose.yml exec -T db pg_dump -U jlpm -Fc jlpm | age -r "$AGE_RECIPIENT" -o "$out.partial"
mv "$out.partial" "$out"

if [ -n "${RCLONE_DEST:-}" ]; then
  command -v rclone >/dev/null || { echo "rclone not found on PATH" >&2; false; }
  rclone copy "$out" "$RCLONE_DEST"
fi

# Local copies older than KEEP_DAYS are pruned; off-site retention is set at the destination.
find "$BACKUP_DIR" -name 'jlpm-*.dump.age' -mtime +"$KEEP_DAYS" -exec rm {} +
echo "Backup written at $(date '+%Y-%m-%d %H:%M:%S'): $out ($(wc -c < "$out" | tr -d ' ') bytes)${RCLONE_DEST:+, copied to $RCLONE_DEST}"

#!/bin/bash
# Installs (or reinstalls) the nightly 2:15 AM backup as a launchd job for the
# current user. Safe to run again after pulling changes.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
label=com.jacoverlaw.jlpm-backup
dest="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

sed -e "s|REPLACE_WITH_REPO_PATH|$repo|" -e "s|REPLACE_WITH_HOME|$HOME|g" \
  "$repo/deploy/$label.plist" > "$dest"
plutil -lint "$dest" >/dev/null

launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$dest"
echo "Installed $dest. Next run: 2:15 AM. Log: $HOME/Library/Logs/jlpm-backup.log"

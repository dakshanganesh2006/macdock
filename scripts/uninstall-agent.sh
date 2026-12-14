#!/bin/bash
# Stop MacDock's launchd agent and remove it from login items. Your data
# (token, layout, icon cache) is kept unless you pass --purge.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LABEL="com.macdock.agent"
DOMAIN="gui/$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
launchctl bootout "$DOMAIN" "$PLIST" >/dev/null 2>&1 || true
if [ -f "$PLIST" ]; then
  launchctl unload -w "$PLIST" >/dev/null 2>&1 || true
  rm -f "$PLIST"
fi

echo "MacDock launchd agent stopped and removed ($PLIST)."

if [ "${1:-}" = "--purge" ]; then
  if [ -d "$PROJECT_DIR/data" ]; then
    rm -rf "$PROJECT_DIR/data"
    echo "Removed $PROJECT_DIR/data (token, layout, devices and cached icons)."
  else
    echo "No data folder to remove."
  fi
else
  echo "Kept your data in $PROJECT_DIR/data (token, layout, devices, cached icons)."
  echo "Run with --purge to delete it as well."
fi

# Confirm the process is gone (launchd can take a moment).
for _ in 1 2 3 4 5; do
  if ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    break
  fi
  sleep 0.4
done
if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  echo "Note: launchd still lists $LABEL. It should disappear after this command finishes; otherwise log out and back in." >&2
fi

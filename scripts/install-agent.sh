#!/bin/bash
# Install MacDock as a per-user launchd agent that starts at login.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LABEL="com.macdock.agent"
DOMAIN="gui/$(id -u)"
AGENTS_DIR="$HOME/Library/LaunchAgents"
PLIST="$AGENTS_DIR/$LABEL.plist"
PORT="${MACDOCK_PORT:-47823}"
DRY_RUN="${DRY_RUN:-0}"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

if ! command -v node >/dev/null 2>&1; then
  echo "MacDock: Node.js is not installed or not on your PATH." >&2
  echo "Install the current Node.js LTS from https://nodejs.org, then run this script again." >&2
  exit 1
fi

# launchd does not load your shell profile (nvm, Homebrew, etc.), so use an
# absolute path. Prefer the stable Homebrew/system symlinks: the Cellar path
# changes whenever Homebrew upgrades Node. Override with MACDOCK_NODE if needed.
NODE_BIN="${MACDOCK_NODE:-}"
if [ -z "$NODE_BIN" ]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      NODE_BIN="$candidate"
      break
    fi
  done
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "MacDock: could not find an executable Node binary." >&2
  exit 1
fi
NODE_VERSION="$("$NODE_BIN" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "MacDock: Node.js 20 or newer is required (found $NODE_VERSION at $NODE_BIN)." >&2
  exit 1
fi
if [ ! -f "$PROJECT_DIR/node_modules/express/package.json" ]; then
  echo "MacDock: dependencies are not installed yet." >&2
  echo "Run:  cd \"$PROJECT_DIR\" && npm install" >&2
  exit 1
fi

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  echo "MacDock: MACDOCK_PORT must be a port between 1 and 65535 (got: $PORT)." >&2
  exit 1
fi

NODE_XML="$(xml_escape "$NODE_BIN")"
PROJECT_XML="$(xml_escape "$PROJECT_DIR")"
SERVER_XML="$(xml_escape "$PROJECT_DIR/server/index.js")"
LOGS_XML="$(xml_escape "$PROJECT_DIR/data/logs")"
OUT_LOG="$LOGS_XML/macdock.out.log"
ERR_LOG="$LOGS_XML/macdock.err.log"

mkdir -p "$PROJECT_DIR/data/logs"
chmod 700 "$PROJECT_DIR/data" "$PROJECT_DIR/data/logs" 2>/dev/null || true

TMP_PLIST="$(mktemp "${TMPDIR:-/tmp}/macdock-agent.XXXXXX.plist")"
trap 'rm -f "$TMP_PLIST"' EXIT

cat >"$TMP_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_XML}</string>
    <string>${SERVER_XML}</string>
    <string>--port</string>
    <string>${PORT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_XML}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key>
    <string>${PORT}</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${OUT_LOG}</string>
  <key>StandardErrorPath</key>
  <string>${ERR_LOG}</string>
</dict>
</plist>
PLIST

if [ "$DRY_RUN" = "1" ]; then
  echo "# Dry run — would install $PLIST"
  cat "$TMP_PLIST"
  exit 0
fi

if ! plutil -lint "$TMP_PLIST" >/dev/null 2>&1; then
  echo "MacDock: generated launchd property list failed validation." >&2
  exit 1
fi

# Unload any previous copy before replacing the plist.
launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
sleep 0.4

if command -v lsof >/dev/null 2>&1; then
  # Give the previous agent a moment to release the port after bootout.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 || break
    sleep 0.3
  done
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "MacDock: port $PORT is already in use by another process." >&2
    echo "Stop that process, or install on another port: MACDOCK_PORT=47824 bash scripts/install-agent.sh" >&2
    lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >&2 || true
    exit 1
  fi
fi

mkdir -p "$AGENTS_DIR"
cp "$TMP_PLIST" "$PLIST"
chmod 644 "$PLIST"

if ! launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null; then
  echo "MacDock: launchctl bootstrap failed. Trying the legacy loader…" >&2
  launchctl load -w "$PLIST"
fi
launchctl enable "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null 2>&1 || true

sleep 1.5
if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  echo "MacDock agent installed and running."
  echo "  Label:    $LABEL"
  echo "  Node:     $NODE_BIN (v$NODE_VERSION)"
  echo "  Plist:    $PLIST"
  echo "  Port:     $PORT"
  echo "  Logs:     $PROJECT_DIR/data/logs/macdock.out.log"
  echo "            $PROJECT_DIR/data/logs/macdock.err.log"
  echo ""
  echo "MacDock now starts automatically when you log in."
  echo "Open the pairing QR/token in the log:"
  echo "  tail -n 80 \"$PROJECT_DIR/data/logs/macdock.out.log\""
  echo "or open http://$(scutil --get LocalHostName 2>/dev/null || hostname).local:$PORT on your phone and enter the token from:"
  echo "  cat \"$PROJECT_DIR/data/token\""
  echo ""
  echo "To stop and remove autostart: bash \"$PROJECT_DIR/scripts/uninstall-agent.sh\""
else
  echo "MacDock: the agent was installed but launchctl does not report it as loaded." >&2
  echo "Check the logs: $PROJECT_DIR/data/logs/macdock.err.log" >&2
  exit 1
fi

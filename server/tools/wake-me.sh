#!/bin/sh
# Rings the tablet alarm until its charger is unplugged. "wake-me.sh stop" silences it remotely.
set -eu
TOKEN_FILE="${WAKE_TOKEN_FILE:-$HOME/.config/server-live/wake-token}"
API="${SERVER_LIVE_URL:-http://192.168.1.39:30874}"
case "${1:-}" in
  "") path=/api/wake ;;
  stop) path=/api/wake/stop ;;
  *) echo "usage: $0 [stop]" >&2; exit 2 ;;
esac
curl -fsS -m 8 -X POST -H "Authorization: Bearer $(cat "$TOKEN_FILE")" "$API$path"
echo

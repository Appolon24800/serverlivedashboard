#!/bin/sh
# Uninstall the tablet screen link. The dashboard app keeps its last screen level.
set -eu

BIN="${HOME}/.local/bin/serverlive-tablet-screen"
AUTOSTART="${HOME}/.config/autostart/serverlive-tablet-screen.desktop"

pkill -f "$BIN" 2>/dev/null || true
rm -f "$BIN" "$AUTOSTART"

echo "Removed $BIN and $AUTOSTART."

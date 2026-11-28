#!/bin/sh
# Install the tablet screen link at user level (no sudo).
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN_DIR="${HOME}/.local/bin"
AUTOSTART="${HOME}/.config/autostart/serverlive-tablet-screen.desktop"

mkdir -p "$BIN_DIR" "$(dirname -- "$AUTOSTART")"
install -m 0755 "$DIR/tablet_screen.py" "$BIN_DIR/serverlive-tablet-screen"

if [ ! -f "$AUTOSTART" ]; then
    cat > "$AUTOSTART" <<EOF
[Desktop Entry]
Type=Application
Name=Server Live Tablet Screen
Exec=$BIN_DIR/serverlive-tablet-screen
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
    echo "Created autostart entry $AUTOSTART."
fi

echo "Installed $BIN_DIR/serverlive-tablet-screen."

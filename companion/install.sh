#!/bin/sh
# Install the ServerLive companion at user level (no sudo).
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN_DIR="${HOME}/.local/bin"
CONFIG_DIR="${HOME}/.config/serverlive"
AUTOSTART="${HOME}/.config/autostart/serverlive-companion.desktop"

mkdir -p "$BIN_DIR" "$CONFIG_DIR" "$(dirname -- "$AUTOSTART")"
install -m 0755 "$DIR/serverlive_companion.py" "$BIN_DIR/serverlive-companion"
install -m 0644 "$DIR/gvariant.py" "$BIN_DIR/gvariant.py"
install -m 0644 "$DIR/mpris.py" "$BIN_DIR/mpris.py"

if [ ! -f "$CONFIG_DIR/companion.env" ]; then
    old_umask=$(umask)
    umask 177
    cat "$DIR/companion.env.example" > "$CONFIG_DIR/companion.env"
    umask "$old_umask"
    echo "Created $CONFIG_DIR/companion.env (mode 0600)."
    echo "Edit it and set SERVER_URL and COMPANION_TOKEN before starting."
fi

if [ ! -f "$AUTOSTART" ]; then
    cat > "$AUTOSTART" <<EOF
[Desktop Entry]
Type=Application
Name=ServerLive Companion
Exec=$BIN_DIR/serverlive-companion
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
    echo "Created autostart entry $AUTOSTART."
fi

echo "Installed $BIN_DIR/serverlive-companion."

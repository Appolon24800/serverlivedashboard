#!/bin/sh
# Remove the ServerLive companion; the config is kept.
set -eu

rm -f "${HOME}/.local/bin/serverlive-companion" \
      "${HOME}/.local/bin/gvariant.py" \
      "${HOME}/.local/bin/mpris.py" \
      "${HOME}/.config/autostart/serverlive-companion.desktop"
echo "Removed companion binary and autostart entry."
echo "Config kept at ~/.config/serverlive/companion.env"

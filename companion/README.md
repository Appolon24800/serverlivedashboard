# ServerLive companion

Linux desktop companion that reports the current MPRIS media player to a
ServerLive dashboard. Python 3 stdlib only; uses `gdbus` (no playerctl).

- Install (user level, no sudo): `cd companion && ./install.sh`
- Uninstall (keeps the config): `./uninstall.sh`
- Config: `~/.config/serverlive/companion.env` (mode 0600) with
  `SERVER_URL` and `COMPANION_TOKEN`; template in `companion.env.example`.
- Run manually: `~/.local/bin/serverlive-companion [path/to/companion.env]`

Reports every 2s poll on change (track, play state, >3s position jump),
heartbeat every 10s, `{stopped:true}` once when nothing plays. Album art
(jpeg/png/webp, <=700 KB) is sent only when it changes and re-sent
periodically (~100s) so a dashboard restart picks it up again. Network
failures back off exponentially up to 60s; HTTP 401 retries every 60s.

Tests: `python3 -m unittest discover -s companion` (uses a localhost HTTP
server). Not verified on a live desktop session: real MPRIS players and
desktop autostart on Artix.

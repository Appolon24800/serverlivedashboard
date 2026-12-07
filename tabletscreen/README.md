# Tablet screen link

Python 3 stdlib script that gives the wall tablet's screen an entry in OpenRGB.

OpenRGB sends the colour of a one-LED E1.31 device to this script. The
brightest colour channel is the screen level: 0 turns the screen off, and 1
to 255 turn it on at that brightness. White gives full brightness. The
level is written to the dashboard app over wireless adb, as the global
setting `serverlive_screen`.

The E1.31 device in `~/.config/OpenRGB/OpenRGB.json`:

    {"ip": "127.0.0.1", "keepalive_time": 1000, "name": "Tablet Screen",
     "num_leds": 1, "rgb_order": 0, "start_channel": 1, "start_universe": 1, "type": 1}

OpenRGB repeats the last colour every second, so the script picks up the
current state after a restart. A level is applied once it has held for
0.8 s, so an animation cannot flicker the screen.

- Install (user level, no sudo): `cd tabletscreen && sh install.sh`
- Uninstall: `sh uninstall.sh`
- Run manually: `~/.local/bin/serverlive-tablet-screen`
- Log: `~/.local/state/serverlive-tablet-screen.log`

Wireless debugging changes its port at every tablet reboot. The script
reads the new one from `adb mdns services` and connects when adb has no
connection to the tablet yet. mDNS listed nothing while the tablet slept
during testing, so a connection lost during sleep may need the screen
woken another way first.

Tests: `python3 -m unittest discover -s tabletscreen`.

When adb lists nothing and mDNS advertises nothing, which is the case for a sleeping tablet after the desktop restarts, the script scans the TCP ports of the tablet with `nmap` and connects to the one that answers. The scan runs at most once every five minutes while a level is waiting. `nmap` must be installed on the desktop.

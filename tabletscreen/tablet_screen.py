#!/usr/bin/env python3
"""Mirrors one OpenRGB E1.31 channel onto the wall tablet's screen level.

OpenRGB sends the colour of a one-LED E1.31 device to this script. The
brightest colour channel becomes the screen level: 0 turns the tablet screen
off, and 1 to 255 turn it on at that brightness. The level is written to the
dashboard app over adb with `settings put global serverlive_screen N`.

Wireless debugging changes its port at every tablet reboot, so the script
rediscovers the tablet with `adb mdns services` when it is not connected.
"""

import logging
import os
import socket
import subprocess
import sys
import time
from logging.handlers import RotatingFileHandler

TABLET_IP = os.environ.get("TABLET_IP", "192.168.1.89")
LISTEN_PORT = int(os.environ.get("LISTEN_PORT", "5568"))
UNIVERSE = int(os.environ.get("UNIVERSE", "1"))
"""First DMX slot of the LED, counted from 1."""
START_CHANNEL = int(os.environ.get("START_CHANNEL", "1"))
STABLE_SECONDS = 0.8
MIN_STEP = 2
RETRY_SECONDS = 20.0
SETTING = "serverlive_screen"

# E1.31 data packet layout (byte offsets, zero based), as sent by OpenRGB 1.1
# and checked against its packets on 2026-11-28:
#   0-1    preamble length 0x0010
#   18-21  root vector, 0x00000004 for a data packet
#   113-114 universe
#   125    DMX512 start code, 0 for lighting data
#   126+   512 slot values
PACKET_LENGTH = 126 + 512
PREAMBLE_LENGTH = b"\x00\x10"
ROOT_VECTOR_DATA = b"\x00\x00\x00\x04"
UNIVERSE_OFFSET = 113
DMX_START_CODE = 0

log = logging.getLogger("tablet_screen")


def parse_level(packet, universe=UNIVERSE, start_channel=START_CHANNEL):
    """Returns the brightest channel of the LED, or None for any other packet."""
    if len(packet) < PACKET_LENGTH:
        return None
    if packet[0:2] != PREAMBLE_LENGTH or packet[18:22] != ROOT_VECTOR_DATA:
        return None
    if packet[UNIVERSE_OFFSET:UNIVERSE_OFFSET + 2] != universe.to_bytes(2, "big"):
        return None
    if packet[125] != DMX_START_CODE:
        return None
    first = 126 + start_channel - 1
    return max(packet[first:first + 3])


class LevelFilter:
    """Holds back a level until it has stopped changing, so an animation cannot flicker the screen."""

    def __init__(self, stable_seconds=STABLE_SECONDS, min_step=MIN_STEP):
        self.stable_seconds = stable_seconds
        self.min_step = min_step
        self.applied = None
        self.candidate = None
        self.candidate_since = None

    def offer(self, level, now):
        """Returns the level to apply now, or None when the screen should stay as it is."""
        if self.candidate != level:
            self.candidate = level
            self.candidate_since = now
        if self.applied is not None and abs(level - self.applied) < self.min_step:
            return None
        if now - self.candidate_since < self.stable_seconds:
            return None
        self.applied = level
        return level


class Tablet:
    """The tablet over wireless adb."""

    def __init__(self, ip=TABLET_IP, runner=subprocess.run):
        self.ip = ip
        self.runner = runner
        self.serial = None

    def adb(self, *args, timeout=20):
        return self.runner(["adb", *args], capture_output=True, text=True, timeout=timeout)

    def online(self):
        """Returns the serial of the connected tablet, connecting to it first when needed."""
        if self.serial and self.state(self.serial) == "device":
            return self.serial
        self.serial = None
        for endpoint in self.endpoints():
            if self.state(endpoint) == "device":
                self.serial = endpoint
                return endpoint
        return None

    def endpoints(self):
        """Endpoints to try: those adb already lists for the tablet, then those mDNS advertises."""
        connected = []
        for line in self.adb("devices").stdout.splitlines()[1:]:
            fields = line.split()
            if fields and fields[0].startswith(self.ip + ":"):
                connected.append(fields[0])
        services = self.adb("mdns", "services", timeout=30).stdout
        advertised = []
        for line in services.splitlines():
            fields = line.split("\t")
            if len(fields) == 3 and fields[1] == "_adb-tls-connect._tcp" and fields[2].startswith(self.ip + ":"):
                advertised.append(fields[2])
        for endpoint in advertised:
            if endpoint not in connected:
                self.adb("connect", endpoint, timeout=15)
        return list(dict.fromkeys(connected + advertised))

    def state(self, serial):
        """Returns the adb state of a serial, such as 'device' or 'offline'."""
        try:
            return self.adb("-s", serial, "get-state", timeout=10).stdout.strip()
        except subprocess.TimeoutExpired:
            return ""

    def set_level(self, level):
        """Writes the screen level. Returns False when the tablet could not be reached."""
        serial = self.online()
        if serial is None:
            return False
        try:
            result = self.adb("-s", serial, "shell", "settings", "put", "global", SETTING, str(level))
        except subprocess.TimeoutExpired:
            self.serial = None
            return False
        if result.returncode != 0:
            self.serial = None
            return False
        return True


def listen(port=LISTEN_PORT):
    socket_ = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    socket_.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    socket_.bind(("0.0.0.0", port))
    socket_.settimeout(1.0)
    return socket_


def main():
    state_dir = os.path.expanduser("~/.local/state")
    os.makedirs(state_dir, exist_ok=True)
    handler = RotatingFileHandler(os.path.join(state_dir, "serverlive-tablet-screen.log"),
                                  maxBytes=100_000, backupCount=1)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[handler, logging.StreamHandler()])
    socket_ = listen()
    log.info("Listening for universe %d, LED at slot %d, tablet %s", UNIVERSE, START_CHANNEL, TABLET_IP)
    levels = LevelFilter()
    tablet = Tablet()
    failed_at = None
    while True:
        try:
            packet, _ = socket_.recvfrom(2048)
        except socket.timeout:
            continue
        level = parse_level(packet)
        if level is None:
            continue
        wanted = levels.offer(level, time.monotonic())
        if wanted is None:
            continue
        if failed_at and time.monotonic() - failed_at < RETRY_SECONDS:
            continue
        if tablet.set_level(wanted):
            failed_at = None
            log.info("Screen level %d", wanted)
        else:
            failed_at = time.monotonic()
            # Forget the level so the same one is offered again once the tablet answers.
            levels.applied = None
            log.warning("Tablet unreachable, retrying in %ds", RETRY_SECONDS)


if __name__ == "__main__":
    sys.exit(main())

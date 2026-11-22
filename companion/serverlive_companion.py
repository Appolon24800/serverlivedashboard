#!/usr/bin/env python3
"""ServerLive desktop companion: reports MPRIS media state to a dashboard.

Polls MPRIS players over the session bus via `gdbus` and POSTs the current
track to <SERVER_URL>/api/companion/now-playing with a bearer token.
"""
import base64
import ipaddress
import json
import os
import signal
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import unquote, urlparse

from gvariant import parse_gvariant  # noqa: F401 - re-exported for tests
from mpris import build_payload, mpris_names, read_player, select_player, should_send

POLL_S = 2.0
MAX_ART_BYTES = 700 * 1024
ART_RESEND_POLLS = 50  # ~100s: periodic art resend covers a dashboard restart
BACKOFF_MAX_S = 60.0


def log(msg):
    sys.stderr.write("serverlive-companion: %s\n" % msg)
    sys.stderr.flush()


# ---------- album art ----------

def detect_art_type(data):
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def load_art(url):
    """Return (base64, mime) for a file:// or http(s) art URL, or None."""
    if not url:
        return None
    try:
        if url.startswith("file://"):
            with open(unquote(urlparse(url).path), "rb") as fh:
                data = fh.read(MAX_ART_BYTES + 1)
        elif url.startswith(("http://", "https://")):
            with urllib.request.urlopen(url, timeout=10) as r:
                data = r.read(MAX_ART_BYTES + 1)
        else:
            return None
    except Exception:
        return None
    mime = detect_art_type(data)
    if len(data) > MAX_ART_BYTES or mime is None:
        return None
    return base64.b64encode(data).decode("ascii"), mime


# ---------- config and delivery ----------

def load_config(path):
    st = os.stat(path)
    if st.st_mode & 0o077:
        raise SystemExit("refusing to start: %s is group- or world-readable; run: chmod 600 %s"
                         % (path, path))
    cfg = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, _, val = line.partition("=")
                cfg[key.strip()] = val.strip().strip('"').strip("'")
    missing = [k for k in ("SERVER_URL", "COMPANION_TOKEN")
               if not cfg.get(k) or any(t in cfg.get(k, "") for t in ("your", "YOUR", "<", "change-me"))]
    if missing:
        raise SystemExit("missing or placeholder values for %s in %s" % (", ".join(missing), path))
    return cfg


def is_private_host(host):
    host = (host or "").strip("[]").split("%")[0]
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local


def check_server_url(url):
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.netloc:
        return
    if parsed.scheme == "http" and is_private_host(parsed.hostname):
        return
    raise SystemExit("refusing non-HTTPS SERVER_URL %r (http is allowed only for loopback/LAN)" % url)


def deliver(server_url, token, payload):
    """POST the payload; return HTTP status code, or None on network failure."""
    url = server_url.rstrip("/") + "/api/companion/now-playing"
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read()
            return r.status
    except urllib.error.HTTPError as e:
        e.read()
        return e.code
    except Exception:
        return None


def delivery_failure_backoff(status, current):
    if status == 401:
        return 60.0
    return min(BACKOFF_MAX_S, current * 2) if current > 0 else 2.0


def run(cfg):
    check_server_url(cfg["SERVER_URL"])
    token = cfg["COMPANION_TOKEN"]  # never logged
    alive = {"on": True}

    def stop(_sig, _frame):
        alive["on"] = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    backoff = 0.0
    next_attempt = 0.0

    def send(payload):
        nonlocal backoff, next_attempt
        status = deliver(cfg["SERVER_URL"], token, payload)
        if status in (200, 201, 204):
            backoff, next_attempt = 0.0, 0.0
            return True
        if status == 401:
            log("server rejected COMPANION_TOKEN (HTTP 401); check the token in the config")
        elif status is None:
            log("delivery failed: network error")
        else:
            log("delivery failed: HTTP %s" % status)
        backoff = delivery_failure_backoff(status, backoff)
        next_attempt = time.monotonic() + backoff
        return False

    current = last_state = last_time = last_sent_time = None
    last_art_url = art = None
    art_pending = True
    stopped_sent = False
    polls = 0
    log("started; reporting to %s" % cfg["SERVER_URL"])
    while alive["on"]:
        tick = time.monotonic()
        try:
            players = [read_player(n) for n in mpris_names()]
        except Exception as e:
            players = None
            log("mpris read failed: %s" % e)
        if players is not None:
            now = time.monotonic()
            state = select_player(players, current)
            current = state["name"] if state else None
            active = state if (state and state["playing"]) else None
            polls += 1
            if active is None:
                if not stopped_sent and now >= next_attempt and send({"stopped": True}):
                    stopped_sent = True
                last_state = last_art_url = art = None
                art_pending = True
            else:
                stopped_sent = False
                if active["art_url"] != last_art_url:
                    last_art_url = active["art_url"]
                    art = load_art(last_art_url)
                    art_pending = True
                if polls % ART_RESEND_POLLS == 0:
                    art_pending = True  # periodic resend covers a server restart
                if now >= next_attempt and should_send(now, last_state, last_time, last_sent_time, active):
                    payload = build_payload(active, art if art_pending else None)
                    if send(payload):
                        last_state, last_time, last_sent_time = active, now, now
                        if "artBase64" in payload:
                            art_pending = False
        time.sleep(max(0.0, POLL_S - (time.monotonic() - tick)))
    log("stopped")


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser(
        "~/.config/serverlive/companion.env")
    try:
        cfg = load_config(path)
    except FileNotFoundError:
        raise SystemExit("config not found: %s (copy companion.env.example there)" % path)
    run(cfg)


if __name__ == "__main__":
    main()

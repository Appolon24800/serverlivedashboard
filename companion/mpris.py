"""MPRIS player polling over gdbus, player selection, and change detection."""
import subprocess

from gvariant import parse_gvariant

HEARTBEAT_S = 10.0
POSITION_JUMP_S = 3.0

DBUS_CALL = ("--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
             "--method", "org.freedesktop.DBus.ListNames")
PROP_GET = ("--object-path", "/org/mpris/MediaPlayer2",
            "--method", "org.freedesktop.DBus.Properties.Get", "org.mpris.MediaPlayer2.Player")


def gdbus(*args):
    r = subprocess.run(["gdbus", "call", "--session", *args],
                       capture_output=True, text=True, timeout=10)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip() or "gdbus failed")
    return parse_gvariant(r.stdout)


def mpris_names():
    names = gdbus(*DBUS_CALL)[0]
    return sorted(n for n in names
                  if isinstance(n, str) and n.startswith("org.mpris.MediaPlayer2."))


def read_player(name):
    def prop(p):
        return gdbus("--dest", name, *PROP_GET, p)[0]

    md = prop("Metadata")
    if not isinstance(md, dict):
        md = {}
    artist = md.get("xesam:artist", "")
    if isinstance(artist, (list, tuple)):
        artist = ", ".join(str(a) for a in artist)
    return {
        "name": name,
        "playing": prop("PlaybackStatus") == "Playing",
        "title": str(md.get("xesam:title") or ""),
        "artist": str(artist or ""),
        "album": str(md.get("xesam:album") or ""),
        "length_us": int(md.get("mpris:length") or 0),
        "pos_us": int(prop("Position") or 0),
        "art_url": str(md.get("mpris:artUrl") or ""),
    }


def select_player(players, current):
    """Prefer a playing player; keep the current one when several play."""
    if not players:
        return None
    by_name = {p["name"]: p for p in players}
    if current in by_name and by_name[current]["playing"]:
        return by_name[current]
    for p in players:
        if p["playing"]:
            return p
    return by_name.get(current, players[0])


def track_key(p):
    return (p.get("title"), p.get("artist"), p.get("album"), p.get("art_url"))


def should_send(now, last_state, last_time, last_sent_time, state):
    """True on track change, play-state change, >3s position jump, or heartbeat."""
    if last_state is None or last_sent_time is None:
        return True
    if track_key(last_state) != track_key(state):
        return True
    if bool(last_state.get("playing")) != bool(state.get("playing")):
        return True
    elapsed = now - last_time
    expected = last_state.get("pos_us", 0) + (elapsed * 1e6 if last_state.get("playing") else 0)
    if abs(state.get("pos_us", 0) - expected) > POSITION_JUMP_S * 1e6:
        return True
    return now - last_sent_time >= HEARTBEAT_S


def build_payload(state, art):
    if state is None or not state["playing"]:
        return {"stopped": True}
    p = {"title": state["title"], "artist": state["artist"], "album": state["album"],
         "duration": round(state["length_us"] / 1e6, 3),
         "position": round(state["pos_us"] / 1e6, 3),
         "playing": True}
    if art:
        p["artBase64"], p["artType"] = art
    return p

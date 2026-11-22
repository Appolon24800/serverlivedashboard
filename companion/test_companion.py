import base64
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import serverlive_companion as sc

META_GDBUS = (
    "({'mpris:artUrl': <'file:///music/cover.png'>, 'mpris:length': <uint64 210000000>,"
    " 'mpris:trackid': <objectpath '/dev/amp/1'>, 'xesam:album': <'Nightfall'>,"
    " 'xesam:artist': ['Anna', 'Bob'], 'xesam:title': <'It\\'s Fine'>,"
    " 'xesam:userRating': <double 0.5>,},)"
)


def _player(name, playing):
    return {"name": name, "playing": playing, "title": "t", "artist": "", "album": "",
            "length_us": 1, "pos_us": 0, "art_url": ""}


class _Recorder(BaseHTTPRequestHandler):
    seen = []
    status = 204
    get_body = b""

    def _record(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        type(self).seen.append((self.path, self.headers.get("Authorization"),
                                json.loads(body or b"{}")))
        self.send_response(type(self).status)
        self.end_headers()

    def do_POST(self):
        self._record()

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Length", str(len(type(self).get_body)))
        self.end_headers()
        self.wfile.write(type(self).get_body)

    def log_message(self, *_):
        pass


def setUpModule():
    global SERVER, URL
    SERVER = ThreadingHTTPServer(("127.0.0.1", 0), _Recorder)
    threading.Thread(target=SERVER.serve_forever, daemon=True).start()
    URL = "http://127.0.0.1:%d" % SERVER.server_address[1]


def tearDownModule():
    SERVER.shutdown()
    SERVER.server_close()


class ParserTests(unittest.TestCase):
    def test_list_names(self):
        v = sc.parse_gvariant("(['org.freedesktop.DBus', 'org.mpris.MediaPlayer2.vlc',],)")
        self.assertEqual(v, (["org.freedesktop.DBus", "org.mpris.MediaPlayer2.vlc"],))

    def test_metadata(self):
        md = sc.parse_gvariant(META_GDBUS)[0]
        self.assertEqual(md["xesam:title"], "It's Fine")
        self.assertEqual(md["xesam:artist"], ["Anna", "Bob"])
        self.assertEqual(md["mpris:length"], 210000000)
        self.assertEqual(md["mpris:artUrl"], "file:///music/cover.png")
        self.assertEqual(md["mpris:trackid"], "/dev/amp/1")

    def test_scalars(self):
        self.assertEqual(sc.parse_gvariant("(int64 12345678,)")[0], 12345678)
        self.assertEqual(sc.parse_gvariant("('Playing',)")[0], "Playing")
        self.assertEqual(sc.parse_gvariant("(uint32 0,)")[0], 0)
        self.assertEqual(sc.parse_gvariant("(@a{sv} {},)"), ({},))
        self.assertEqual(sc.parse_gvariant("([byte 0xff, 0xd8],)")[0], b"\xff\xd8")
        self.assertEqual(sc.parse_gvariant("(true,)")[0], True)

    def test_malformed(self):
        for bad in ("('oops'", "(", "uint64", "([], extra)"):
            with self.assertRaises(ValueError, msg=bad):
                sc.parse_gvariant(bad)


class SelectTests(unittest.TestCase):
    def test_prefers_playing(self):
        sel = sc.select_player([_player("a", False), _player("b", True)], None)
        self.assertEqual(sel["name"], "b")

    def test_keeps_current_when_several_playing(self):
        players = [_player("a", True), _player("b", True)]
        self.assertEqual(sc.select_player(players, "a")["name"], "a")
        self.assertEqual(sc.select_player(players, "b")["name"], "b")

    def test_switches_when_current_stops(self):
        players = [_player("a", False), _player("b", True)]
        self.assertEqual(sc.select_player(players, "a")["name"], "b")

    def test_empty_and_all_stopped(self):
        self.assertIsNone(sc.select_player([], "a"))
        only = [_player("a", False)]
        self.assertEqual(sc.select_player(only, "a")["name"], "a")
        self.assertEqual(sc.select_player(only, None)["name"], "a")


class ChangeTests(unittest.TestCase):
    def _state(self, playing=True, pos=0, title="t"):
        return {"playing": playing, "pos_us": pos, "title": title,
                "artist": "a", "album": "l", "art_url": ""}

    def test_first_send(self):
        self.assertTrue(sc.should_send(0, None, None, None, self._state()))

    def test_unchanged_and_heartbeat(self):
        last, lt, ls = self._state(), 0.0, 0.0
        self.assertFalse(sc.should_send(4, last, lt, ls, self._state(pos=4_000_000)))
        self.assertTrue(sc.should_send(11, last, lt, ls, self._state(pos=11_000_000)))

    def test_seek(self):
        last, lt, ls = self._state(pos=1_000_000), 0.0, 0.0
        self.assertFalse(sc.should_send(2, last, lt, ls, self._state(pos=2_000_000)))
        self.assertTrue(sc.should_send(2, last, lt, ls, self._state(pos=30_000_000)))

    def test_pause_and_track_change(self):
        last, lt, ls = self._state(), 0.0, 0.0
        self.assertTrue(sc.should_send(2, last, lt, ls, self._state(playing=False)))
        self.assertTrue(sc.should_send(2, last, lt, ls, self._state(title="other")))


class ArtTests(unittest.TestCase):
    def test_file_art_types_and_limit(self):
        with tempfile.TemporaryDirectory() as d:
            png = os.path.join(d, "c.png")
            with open(png, "wb") as fh:
                fh.write(b"\x89PNG\r\n\x1a\n" + b"0" * 64)
            b64, mime = sc.load_art("file://" + png)
            self.assertEqual(mime, "image/png")
            self.assertEqual(base64.b64decode(b64)[:8], b"\x89PNG\r\n\x1a\n")
            big = os.path.join(d, "big.jpg")
            with open(big, "wb") as fh:
                fh.write(b"\xff\xd8\xff" + b"0" * sc.MAX_ART_BYTES)
            self.assertIsNone(sc.load_art("file://" + big))
            gif = os.path.join(d, "c.gif")
            with open(gif, "wb") as fh:
                fh.write(b"GIF89a" + b"0" * 64)
            self.assertIsNone(sc.load_art("file://" + gif))
            self.assertIsNone(sc.load_art("desktop://nowhere"))

    def test_http_art(self):
        _Recorder.get_body = b"RIFF\x00\x00\x00\x00WEBPVP8 "
        try:
            b64, mime = sc.load_art(URL + "/cover.webp")
        finally:
            _Recorder.get_body = b""
        self.assertEqual(mime, "image/webp")
        self.assertEqual(base64.b64decode(b64)[:4], b"RIFF")


class ConfigTests(unittest.TestCase):
    def test_permissions(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "companion.env")
            with open(path, "w") as fh:
                fh.write("SERVER_URL=%s\nCOMPANION_TOKEN=tok\n" % URL)
            os.chmod(path, 0o600)
            self.assertEqual(sc.load_config(path)["SERVER_URL"], URL)
            for mode in (0o644, 0o640, 0o666):
                os.chmod(path, mode)
                with self.assertRaises(SystemExit, msg=oct(mode)):
                    sc.load_config(path)

    def test_missing_or_placeholder_values(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "companion.env")
            with open(path, "w") as fh:
                fh.write("SERVER_URL=%s\n" % URL)
            os.chmod(path, 0o600)
            with self.assertRaises(SystemExit):
                sc.load_config(path)
            with open(path, "w") as fh:
                fh.write("SERVER_URL=%s\nCOMPANION_TOKEN=your-token-here\n" % URL)
            with self.assertRaises(SystemExit):
                sc.load_config(path)


class UrlTests(unittest.TestCase):
    def test_policy(self):
        for url in ("https://example.com", "https://dash.lan:8443", "http://127.0.0.1:8080",
                    "http://localhost:3000", "http://192.168.1.10/", "http://10.0.0.2/",
                    "http://172.16.0.5/", "http://[fd00::1]/"):
            sc.check_server_url(url)  # must not raise
        for url in ("http://example.com", "http://8.8.8.8/", "ftp://127.0.0.1", "file:///x", ""):
            with self.assertRaises(SystemExit, msg=url):
                sc.check_server_url(url)


class PayloadTests(unittest.TestCase):
    def test_stopped(self):
        self.assertEqual(sc.build_payload(None, None), {"stopped": True})
        self.assertEqual(sc.build_payload(_player("a", False), None), {"stopped": True})

    def test_fields_and_units(self):
        p = _player("a", True)
        p.update(title="T", artist="X", album="L", length_us=1_000_000, pos_us=250_000)
        out = sc.build_payload(p, ("QkFTRQ==", "image/png"))
        self.assertEqual(out["duration"], 1.0)
        self.assertEqual(out["position"], 0.25)
        self.assertEqual(out["artBase64"], "QkFTRQ==")
        self.assertEqual(out["artType"], "image/png")
        self.assertNotIn("artBase64", sc.build_payload(p, None))


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        _Recorder.seen = []

    def test_post_ok(self):
        payload = sc.build_payload(dict(_player("a", True), title="Song", length_us=210_000_000,
                                        pos_us=1_500_000), None)
        self.assertEqual(sc.deliver(URL, "sekrit", payload), 204)
        path, auth, body = _Recorder.seen[-1]
        self.assertEqual(path, "/api/companion/now-playing")
        self.assertEqual(auth, "Bearer sekrit")
        self.assertEqual(body["title"], "Song")

    def test_backoff_growth(self):
        self.assertEqual(sc.delivery_failure_backoff(None, 0.0), 2.0)
        self.assertEqual(sc.delivery_failure_backoff(500, 2.0), 4.0)
        self.assertEqual(sc.delivery_failure_backoff(None, 32.0), 60.0)
        self.assertEqual(sc.delivery_failure_backoff(None, 60.0), 60.0)
        self.assertEqual(sc.delivery_failure_backoff(401, 0.0), 60.0)
        self.assertEqual(sc.delivery_failure_backoff(401, 4.0), 60.0)

    def test_401_and_network_failure(self):
        _Recorder.status = 401
        try:
            self.assertEqual(sc.deliver(URL, "sekrit", {"stopped": True}), 401)
        finally:
            _Recorder.status = 204
        self.assertIsNone(sc.deliver("http://127.0.0.1:1", "sekrit", {"stopped": True}))


if __name__ == "__main__":
    unittest.main()

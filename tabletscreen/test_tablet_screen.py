import subprocess
import time
import unittest

from tablet_screen import Controller, LevelFilter, PACKET_LENGTH, SCAN_COOLDOWN_SECONDS, Tablet, parse_level


def sACn_packet(rgb=(0, 0, 0), universe=1, start_slot=0, sequence=0):
    """Builds a packet with the field offsets OpenRGB 1.1 uses."""
    packet = bytearray(PACKET_LENGTH)
    packet[0:2] = b"\x00\x10"
    packet[4:12] = b"ASC-E1.17"
    packet[16:18] = b"\x72\x6e"
    packet[18:22] = b"\x00\x00\x00\x04"
    packet[38:40] = b"\x72\x58"
    packet[40:44] = b"\x00\x00\x00\x02"
    packet[108] = 100
    packet[111] = sequence
    packet[113:115] = universe.to_bytes(2, "big")
    packet[115:126] = b"\x72\x0b\x02\xa1\x00\x00\x00\x01\x02\x01\x00"
    packet[126 + start_slot:129 + start_slot] = bytes(rgb)
    return bytes(packet)


class ParseLevelTests(unittest.TestCase):
    def test_reads_the_brightest_channel_of_the_first_led(self):
        self.assertEqual(parse_level(sACn_packet((0, 200, 40))), 200)

    def test_reads_a_led_that_starts_later(self):
        self.assertEqual(parse_level(sACn_packet((90, 10, 10), start_slot=4), start_channel=5), 90)

    def test_black_is_zero(self):
        self.assertEqual(parse_level(sACn_packet()), 0)

    def test_follows_the_rolling_sequence_number(self):
        self.assertEqual(parse_level(sACn_packet((7, 7, 7), sequence=255)), 7)

    def test_ignores_other_universes_and_malformed_packets(self):
        self.assertIsNone(parse_level(sACn_packet((1, 2, 3), universe=2)))
        self.assertIsNone(parse_level(b"\x00\x10"))
        self.assertIsNone(parse_level(bytes(PACKET_LENGTH)))
        self.assertIsNone(parse_level(sACn_packet()[:125] + b"\xCC" + sACn_packet()[126:]))


class LevelFilterTests(unittest.TestCase):
    def test_applies_a_level_once_it_is_stable(self):
        levels = LevelFilter(stable_seconds=0.8)
        self.assertIsNone(levels.offer(120, 0.0))
        self.assertIsNone(levels.offer(120, 0.5))
        self.assertEqual(levels.offer(120, 0.9), 120)

    def test_restarts_the_wait_when_the_level_moves(self):
        levels = LevelFilter(stable_seconds=0.8)
        levels.offer(120, 0.0)
        self.assertIsNone(levels.offer(60, 0.5))
        self.assertIsNone(levels.offer(60, 1.1))
        self.assertEqual(levels.offer(60, 1.4), 60)

    def test_ignores_small_changes_and_accepts_off(self):
        levels = LevelFilter(stable_seconds=0.8, min_step=2)
        levels.offer(120, 0.0)
        levels.offer(120, 1.0)
        self.assertIsNone(levels.offer(121, 2.0))
        self.assertIsNone(levels.offer(0, 3.0))
        self.assertEqual(levels.offer(0, 3.9), 0)


class TabletTests(unittest.TestCase):
    def test_connects_to_the_discovered_endpoint_and_remembers_it(self):
        replies = {
            ("devices",): "List of devices attached\n\n",
            ("mdns", "services"): "adb-tablet (2)\t_adb-tls-connect._tcp\t192.168.1.89:33429\n",
            ("connect", "192.168.1.89:33429"): "connected to 192.168.1.89:33429",
            ("-s", "192.168.1.89:33429", "get-state"): "device\n",
        }
        calls = []

        def runner(args, capture_output, text, timeout):
            calls.append(args[1:])
            return subprocess.CompletedProcess(args, 0, stdout=replies.get(tuple(args[1:]), ""), stderr="")

        tablet = Tablet(runner=runner)
        self.assertTrue(tablet.set_level(0))
        self.assertEqual(tuple(calls[-1]), ("-s", "192.168.1.89:33429", "shell", "settings", "put",
                                     "global", "serverlive_screen", "0"))
        self.assertTrue(tablet.set_level(255))
        self.assertEqual([tuple(c) for c in calls[-2:]], [("-s", "192.168.1.89:33429", "get-state"),
                                      ("-s", "192.168.1.89:33429", "shell", "settings", "put",
                                       "global", "serverlive_screen", "255")])

    def test_uses_the_connection_adb_already_has(self):
        replies = {
            ("devices",): "List of devices attached\n192.168.1.89:33429\tdevice product:TB330FUP\n",
            ("mdns", "services"): "List of discovered mdns services\n\n",
        }
        calls = []

        def runner(args, capture_output, text, timeout):
            calls.append(args[1:])
            return subprocess.CompletedProcess(args, 0, stdout=replies.get(tuple(args[1:]), "device\n"), stderr="")

        tablet = Tablet(runner=runner)
        self.assertTrue(tablet.set_level(0))
        self.assertNotIn(("connect", "192.168.1.89:33429"), calls)
        self.assertEqual(tuple(calls[-1][3:]), ("settings", "put", "global", "serverlive_screen", "0"))

    def test_scans_for_the_port_of_a_sleeping_tablet(self):
        replies = {
            ("devices",): "List of devices attached\n\n",
            ("mdns", "services"): "List of discovered mdns services\n\n",
            ("nmap", "-Pn", "-p-", "--open", "-T4", "192.168.1.89"): "Starting Nmap\n34727/tcp open  unknown\nNmap done: 1 host\n",
            ("connect", "192.168.1.89:34727"): "connected to 192.168.1.89:34727",
            ("-s", "192.168.1.89:34727", "get-state"): "device\n",
        }
        calls = []

        def runner(args, capture_output, text, timeout):
            calls.append(tuple(args[1:]))
            return subprocess.CompletedProcess(args, 0, stdout=replies.get(tuple(args[1:]), "device\n"), stderr="")

        tablet = Tablet(runner=runner)
        self.assertTrue(tablet.set_level(255))
        self.assertIn(("nmap", "-Pn", "-p-", "--open", "-T4", "192.168.1.89"), calls)
        # Once connected, the scan is not repeated.
        self.assertTrue(tablet.set_level(0))
        self.assertEqual(sum(call[:4] == ("nmap", "-Pn", "-p-", "--open") for call in calls), 1)

    def test_scans_again_only_after_the_cooldown(self):
        replies = {
            ("devices",): "List of devices attached\n\n",
            ("mdns", "services"): "",
            ("nmap", "-Pn", "-p-", "--open", "-T4", "192.168.1.89"): "",
        }
        calls = []

        def runner(args, capture_output, text, timeout):
            calls.append(tuple(args[1:]))
            return subprocess.CompletedProcess(args, 0, stdout=replies.get(tuple(args[1:]), ""), stderr="")

        tablet = Tablet(runner=runner)
        tablet.scanned_at = time.monotonic()
        self.assertEqual(tablet.endpoints(), [])
        self.assertEqual(sum(call[:1] == ("nmap",) for call in calls), 0)
        tablet.scanned_at -= SCAN_COOLDOWN_SECONDS
        self.assertEqual(tablet.endpoints(), [])
        self.assertEqual(sum(call[:1] == ("nmap",) for call in calls), 1)

    def test_reports_failure_when_nothing_answers(self):
        replies = {
            ("devices",): "List of devices attached\n\n",
            ("mdns", "services"): "",
        }

        def runner(args, capture_output, text, timeout):
            return subprocess.CompletedProcess(args, 0, stdout=replies.get(tuple(args[1:]), ""), stderr="")

        self.assertFalse(Tablet(runner=runner).set_level(0))


class ControllerTests(unittest.TestCase):
    def test_retries_same_level_after_cooldown_when_tablet_returns(self):
        class FakeTablet:
            def __init__(self):
                self.reachable = False
                self.calls = []

            def set_level(self, level):
                self.calls.append(level)
                return self.reachable

        tablet = FakeTablet()
        controller = Controller(tablet, LevelFilter(stable_seconds=0.8), retry_seconds=20.0)
        self.assertIsNone(controller.handle(0, 0.0))
        self.assertFalse(controller.handle(0, 1.0))
        self.assertEqual(tablet.calls, [0])
        # Keepalive packets during cooldown must not lock in the failed level.
        self.assertIsNone(controller.handle(0, 2.0))
        self.assertIsNone(controller.handle(0, 10.0))
        self.assertEqual(tablet.calls, [0])
        # Once the cooldown passes and the tablet answers, the same level is applied.
        tablet.reachable = True
        self.assertTrue(controller.handle(0, 21.0))
        self.assertEqual(tablet.calls, [0, 0])
        # Subsequent identical keepalive packets do not re-send.
        self.assertIsNone(controller.handle(0, 22.0))
        self.assertEqual(tablet.calls, [0, 0])


if __name__ == "__main__":
    unittest.main()

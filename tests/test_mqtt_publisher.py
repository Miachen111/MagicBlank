"""TouchPublisher 握手與事件序列；以假 MQTT client 測試，不需 Broker。"""

import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from check_contract import validate_event, validate_sequence  # noqa: E402

from vision.mqtt_publisher import MqttSettings, TouchPublisher, load_env_file  # noqa: E402

SIZE = (1640, 1232)
TIP = (753.0, 249.0)


class FakeClient:
    def __init__(self):
        self.published, self.subscribed = [], []

    def publish(self, topic, payload, qos, retain):
        assert qos == 1 and retain is False
        self.published.append((topic, json.loads(payload)))

    def subscribe(self, topic, qos):
        self.subscribed.append(topic)

    def touches(self):
        return [p for t, p in self.published if t.endswith("/touch")]


def step(state, event=None, zone=None, press_id=None, valid=True):
    return SimpleNamespace(state=state, event=event, zone=zone, press_id=press_id, valid=valid)


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.now = 0.0
        self.sessions = iter(f"s{i}" for i in range(1, 10))
        self.client = FakeClient()
        self.pub = TouchPublisher(self.client, "desk-01", SIZE, clock=lambda: self.now,
                                  wall_ms=lambda: 1000, new_session_id=lambda: next(self.sessions))

    def ready(self, session=None, nonce="n1", **extra):
        payload = {"schema_version": 1, "device_id": "desk-01", "session_id": session or self.pub.session_id,
                   "source": "vision", "handshake_nonce": nonce, "expires_in_ms": 5000, "timestamp_ms": 1}
        payload.update(extra)
        return json.dumps(payload).encode()

    def activate(self):
        self.pub.on_connected()
        self.assertTrue(self.pub.on_ready(self.ready()))

    def feed(self, *steps, dt=0.2):
        out = []
        for s in steps:
            sent = self.pub.handle(s, TIP if s.valid else None, 1.0 if s.valid else None)
            if sent:
                out.append(sent["event"])
            self.now += dt
        return out

    def test_handshake_order_and_ack(self):
        self.pub.on_connected()
        self.assertEqual(self.client.subscribed, ["ghosttouch/v1/desk-01/session/ready"])
        topic, hello = self.client.published[0]
        self.assertEqual(topic, "ghosttouch/v1/desk-01/session/hello")
        self.assertEqual((hello["session_id"], hello["source"], hello["schema_version"]), ("s1", "vision", 1))
        self.assertIsNone(self.pub.handle(step("hover"), TIP, 50.0))  # 握手前不送觸控
        self.assertTrue(self.pub.on_ready(self.ready(nonce="abc")))
        topic, ack = self.client.published[-1]
        self.assertEqual((topic, ack["handshake_nonce"], ack["session_id"]),
                         ("ghosttouch/v1/desk-01/session/ack", "abc", "s1"))

    def test_rejects_foreign_ready(self):
        self.pub.on_connected()
        for bad in (self.ready(session="old"), self.ready(device_id="desk-02"), self.ready(nonce=""),
                    self.ready(source="simulated"), b"not json"):
            self.assertFalse(self.pub.on_ready(bad))
        self.assertFalse(self.pub.active)

    def test_full_press_is_valid_v2(self):
        self.activate()
        sent = self.feed(step("hover"), step("candidate", zone="left"),
                         step("pressed", "touch_down", "left", 1), step("pressed", zone="left", press_id=1),
                         step("hover", "touch_up", "left", 1), step("need_release", "tracking_lost", valid=False))
        self.assertEqual(sent, ["hover", "hover", "touch_down", "hover", "touch_up", "tracking_lost"])
        events = self.client.touches()
        for event in events:
            validate_event(event)
        validate_sequence(events)
        self.assertEqual([e["seq"] for e in events], list(range(1, 7)))
        self.assertIsNone(events[-1]["press_id"])

    def test_lost_while_pressed_carries_press(self):
        self.activate()
        self.feed(step("hover"), step("pressed", "touch_down", "right", 4),
                  step("need_release", "tracking_lost", press_id=4, valid=False))
        events = self.client.touches()
        validate_sequence(events)
        self.assertEqual(events[-1]["press_id"], 4)

    def test_hover_throttled(self):
        self.activate()
        sent = self.feed(*[step("hover")] * 10, dt=0.03)  # 300 ms 內 10 幀
        self.assertEqual(len(sent), 3)

    def test_first_event_must_be_hover(self):
        self.activate()
        self.assertEqual(self.feed(step("pressed", "touch_down", "left", 1)), [])

    def test_tracking_lost_requires_hover_before_next_touch_down(self):
        self.activate()
        # 即使距離上次 hover 未滿 hover_interval_ms，tracking_lost 後也須先送 hover 才允許 touch_down
        sent = self.feed(
            step("hover"),
            step("need_release", "tracking_lost", valid=False),
            step("pressed", "touch_down", "left", 1),
            step("hover"),
            step("pressed", "touch_down", "left", 2),
            dt=0.01,
        )
        self.assertEqual(sent, ["hover", "tracking_lost", "hover", "touch_down"])
        validate_sequence(self.client.touches())

    def test_reconnect_drops_old_press_and_starts_new_session(self):
        self.activate()
        self.feed(step("hover"), step("pressed", "touch_down", "left", 1))
        self.pub.on_disconnected()
        self.assertIsNone(self.pub.handle(step("hover", "touch_up", "left", 1), TIP, 50.0))
        self.pub.on_connected()
        self.assertEqual(self.pub.session_id, "s2")
        self.assertTrue(self.pub.on_ready(self.ready()))
        # 斷線前開始的按壓：新 session 只看到 hover，不會有孤立的 touch_up
        sent = self.feed(step("pressed", zone="left", press_id=1), step("hover", "touch_up", "left", 1),
                         step("pressed", "touch_down", "right", 2))
        self.assertEqual(sent, ["hover", "hover", "touch_down"])
        new = [e for e in self.client.touches() if e["session_id"] == "s2"]
        validate_sequence(new)
        self.assertEqual(new[0]["seq"], 1)

    def test_handshake_retry_uses_new_session(self):
        self.pub.on_connected()
        self.now += 5.1
        self.pub.tick()
        hellos = [p for t, p in self.client.published if t.endswith("/hello")]
        self.assertEqual([h["session_id"] for h in hellos], ["s1", "s2"])
        self.assertFalse(self.pub.on_ready(self.ready(session="s1")))


class SettingsTests(unittest.TestCase):
    def test_remote_requires_credentials(self):
        with self.assertRaises(ValueError):
            MqttSettings.from_env({"MQTT_HOST": "192.0.2.10"})
        settings = MqttSettings.from_env({"MQTT_HOST": "192.0.2.10", "MQTT_USERNAME": "vision",
                                          "MQTT_PASSWORD": "x"})
        self.assertEqual((settings.port, settings.device_id), (1883, "desk-01"))
        MqttSettings.from_env({})  # 本機可匿名（Broker 端是否允許另計）

    def test_env_file_parsing(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, ".env")
            path.write_text("# c\nMQTT_HOST=127.0.0.1\nMQTT_PORT = 1884\n", encoding="utf-8")
            env = load_env_file(path)
        self.assertEqual((env["MQTT_HOST"], env["MQTT_PORT"]), ("127.0.0.1", "1884"))


if __name__ == "__main__":
    unittest.main()

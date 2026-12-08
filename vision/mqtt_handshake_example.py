"""Reference helper for Vision (A) to speak v1 3-step session handshake (D007).

Uses Python standard library only so A can verify payload format before choosing
an MQTT client package (e.g. paho-mqtt). Run `python vision/mqtt_handshake_example.py --self-test`
to verify the handshake and touch payload sequence offline (no Broker or hardware required).
"""

from __future__ import annotations

import argparse
import json
import time
import uuid
from dataclasses import dataclass, field


def _now_ms() -> int:
    return int(time.time() * 1000)


@dataclass
class V1VisionSession:
    """Build v1 handshake and touch payloads for ghosttouch/v1/<device_id>/*."""

    device_id: str = "desk-01"
    source: str = "vision"
    mode: str = "surface_touch"
    session_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    seq: int = 0
    handshake_nonce: str | None = None
    active: bool = False

    def topic(self, suffix: str) -> str:
        return f"ghosttouch/v1/{self.device_id}/{suffix}"

    def build_hello(self) -> tuple[str, dict]:
        """Step 1: publish to session/hello (QoS 1, retain=False) after subscribing to session/ready."""
        payload = {
            "schema_version": 1,
            "device_id": self.device_id,
            "session_id": self.session_id,
            "source": self.source,
            "mode": self.mode,
            "timestamp_ms": _now_ms(),
        }
        return self.topic("session/hello"), payload

    def build_ack_from_ready(self, ready: dict) -> tuple[str, dict]:
        """Step 3: validate received session/ready and build session/ack echoing handshake_nonce."""
        if (
            not isinstance(ready, dict)
            or ready.get("schema_version") != 1
            or ready.get("device_id") != self.device_id
            or ready.get("session_id") != self.session_id
            or ready.get("source") != self.source
        ):
            raise ValueError("ready payload does not match current vision session")
        nonce = ready.get("handshake_nonce")
        if not isinstance(nonce, str) or not nonce.strip():
            raise ValueError("ready payload missing valid handshake_nonce")
        self.handshake_nonce = nonce
        self.active = True
        payload = {
            "schema_version": 1,
            "device_id": self.device_id,
            "session_id": self.session_id,
            "source": self.source,
            "handshake_nonce": nonce,
            "timestamp_ms": _now_ms(),
        }
        return self.topic("session/ack"), payload

    def build_touch(
        self,
        event: str,
        x: float | None = None,
        y: float | None = None,
        distance_mm: float | None = None,
        confidence: float | None = None,
    ) -> tuple[str, dict]:
        """Build a monotonically increasing v1 touch event after handshake activation."""
        if not self.active:
            raise RuntimeError("Complete hello -> ready -> ack before sending touch events")
        if event == "tracking_lost":
            x = y = distance_mm = confidence = None
        elif x is None or y is None:
            raise ValueError("Non-lost events require normalized x and y in [0, 1]")
        if self.mode == "surface_touch" and event == "touch_down" and distance_mm is None:
            raise ValueError("surface_touch touch_down requires valid distance_mm")
        self.seq += 1
        payload = {
            "schema_version": 1,
            "device_id": self.device_id,
            "session_id": self.session_id,
            "seq": self.seq,
            "timestamp_ms": _now_ms(),
            "source": self.source,
            "mode": self.mode,
            "event": event,
            "x": x,
            "y": y,
            "distance_mm": distance_mm,
            "confidence": confidence,
        }
        return self.topic("touch"), payload


def run_self_test() -> None:
    session = V1VisionSession(device_id="desk-01", source="vision", mode="surface_touch")
    hello_topic, hello = session.build_hello()
    simulated_ready = {
        "schema_version": 1,
        "device_id": session.device_id,
        "session_id": session.session_id,
        "source": session.source,
        "handshake_nonce": "nonce-local-self-test",
        "expires_in_ms": 5000,
        "timestamp_ms": _now_ms(),
    }
    ack_topic, ack = session.build_ack_from_ready(simulated_ready)
    hover_topic, hover = session.build_touch("hover", x=0.2, y=0.5, distance_mm=25.0, confidence=0.9)
    down_topic, down = session.build_touch("touch_down", x=0.2, y=0.5, distance_mm=2.0, confidence=0.9)
    up_topic, up = session.build_touch("touch_up", x=0.2, y=0.5, distance_mm=20.0, confidence=0.9)
    lost_topic, lost = session.build_touch("tracking_lost")

    assert hello_topic == "ghosttouch/v1/desk-01/session/hello"
    assert ack_topic == "ghosttouch/v1/desk-01/session/ack"
    assert ack["handshake_nonce"] == "nonce-local-self-test"
    assert hover_topic == down_topic == up_topic == lost_topic == "ghosttouch/v1/desk-01/touch"
    assert [hover["seq"], down["seq"], up["seq"], lost["seq"]] == [1, 2, 3, 4]
    assert lost["x"] is None and lost["distance_mm"] is None

    print("PASS: vision v1 handshake & touch payload self-test (offline; no Broker or hardware)")
    print(json.dumps({"hello": hello, "ack": ack, "touch_down": down}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="Vision v1 MQTT handshake payload helper")
    parser.add_argument("--self-test", action="store_true", help="Run offline payload verification")
    args = parser.parse_args()
    if args.self_test:
        run_self_test()
    else:
        parser.print_help()


if __name__ == "__main__":
    main()

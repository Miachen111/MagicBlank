"""視覺端 MQTT 發送：s1 三步握手後送觸控事件 v2（shared/PROTOCOL.md）。

- 每次（重新）連線都產生新 session_id，先訂閱 ready 再送 hello，收到相符 ready 後送 ack 才啟用。
- 未啟用、斷線中一律不送觸控，也不排隊補送；重連不重播舊事件。
- 啟用後（含 tracking_lost 恢復後）第一筆一定是 hover。touch_up／tracking_lost 只引用本 session 已送出的 touch_down，
  連線前就開始的按壓在新 session 中不會產生任何按鍵動作。
- hover 依間隔節流；touch_down／touch_up／tracking_lost 不節流。
所有訊息 QoS 1、retain=false。
"""

from __future__ import annotations

from dataclasses import dataclass
import ipaddress
import json
import os
from pathlib import Path
import threading
import time
import uuid

QOS = 1
HANDSHAKE_RETRY_S = 5.0


def load_env_file(path: Path) -> dict:
    """讀 KEY=VALUE 行（不支援引號展開）；程序環境變數優先於檔案。"""
    values = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip()
    values.update({k: v for k, v in os.environ.items() if k.startswith(("MQTT_", "GHOSTTOUCH_"))})
    return values


def is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


@dataclass(frozen=True)
class MqttSettings:
    host: str
    port: int
    username: str | None
    password: str | None
    device_id: str

    @classmethod
    def from_env(cls, env: dict) -> "MqttSettings":
        host = env.get("MQTT_HOST", "127.0.0.1")
        username = env.get("MQTT_USERNAME") or None
        password = env.get("MQTT_PASSWORD") or None
        if not is_loopback(host) and not (username and password):
            raise ValueError("連到非本機 Broker 時必須設定 MQTT_USERNAME 與 MQTT_PASSWORD")
        if bool(username) != bool(password):
            raise ValueError("MQTT_USERNAME 與 MQTT_PASSWORD 須同時設定")
        return cls(host, int(env.get("MQTT_PORT", "1883")), username, password,
                   env.get("GHOSTTOUCH_DEVICE_ID", "desk-01"))


class TouchPublisher:
    def __init__(self, client, device_id: str, image_size, hover_interval_ms: float = 100.0,
                 clock=time.monotonic, wall_ms=lambda: time.time_ns() // 1_000_000,
                 new_session_id=lambda: str(uuid.uuid4())):
        self.client = client
        self.device_id = device_id
        self.image_size = image_size
        self.hover_interval_ms = hover_interval_ms
        self._clock, self._wall_ms, self._new_session_id = clock, wall_ms, new_session_id
        self._lock = threading.Lock()
        self.session_id: str | None = None
        self.active = False
        self._seq = 0
        self._sent_hover = False
        self._open_press: int | None = None
        self._last_hover_s = -1e9
        self._hello_sent_s = None
        self.status = "disconnected"

    def topic(self, suffix: str) -> str:
        return f"ghosttouch/v1/{self.device_id}/{suffix}"

    # ---- 連線與握手（由 MQTT 回呼執行緒呼叫） ----
    def on_connected(self):
        with self._lock:
            self._reset("handshaking")
            self.session_id = self._new_session_id()
            self.client.subscribe(self.topic("session/ready"), qos=QOS)
            self._send_hello()

    def on_disconnected(self):
        with self._lock:
            self._reset("disconnected")
            self.session_id = None

    def on_ready(self, payload: bytes) -> bool:
        with self._lock:
            try:
                ready = json.loads(payload)
            except (ValueError, UnicodeDecodeError):
                return False
            if (
                self.status != "handshaking" or not isinstance(ready, dict)
                or ready.get("schema_version") != 1 or ready.get("device_id") != self.device_id
                or ready.get("session_id") != self.session_id or ready.get("source") != "vision"
                or not isinstance(ready.get("handshake_nonce"), str) or not ready["handshake_nonce"]
            ):
                return False  # 不是本次握手的 ready（含舊 session 重播）
            self._publish("session/ack", {
                "schema_version": 1, "device_id": self.device_id, "session_id": self.session_id,
                "source": "vision", "handshake_nonce": ready["handshake_nonce"],
                "timestamp_ms": self._wall_ms(),
            })
            self.active, self.status = True, "active"
            return True

    def tick(self):
        """主迴圈每幀呼叫：握手逾時則換新 session 重送 hello。"""
        with self._lock:
            if self.status == "handshaking" and self._clock() - self._hello_sent_s >= HANDSHAKE_RETRY_S:
                self.session_id = self._new_session_id()
                self._send_hello()

    def _send_hello(self):
        self._publish("session/hello", {
            "schema_version": 1, "device_id": self.device_id, "session_id": self.session_id,
            "source": "vision", "mode": "surface_touch", "timestamp_ms": self._wall_ms(),
        })
        self._hello_sent_s = self._clock()

    def _reset(self, status):
        self.active, self.status = False, status
        self._seq, self._sent_hover, self._open_press = 0, False, None
        self._last_hover_s = -1e9

    # ---- 觸控事件（主迴圈呼叫） ----
    def handle(self, step, left_tip, height_px) -> dict | None:
        """step 為 TouchStateMachine.update 的結果；回傳實際送出的事件或 None。"""
        with self._lock:
            if not self.active:
                return None
            now = self._clock()
            event = step.event
            if event == "touch_down":
                if not self._sent_hover:
                    return None  # 啟用或追蹤恢復後須先送 hover
                self._open_press = step.press_id
                return self._send_touch("touch_down", step.zone, step.press_id, left_tip, height_px)
            if event == "touch_up":
                if self._open_press is None or step.press_id != self._open_press:
                    event = None  # 本 session 未送出對應 touch_down，只當作游標更新
                else:
                    self._open_press = None
                    return self._send_touch("touch_up", step.zone, step.press_id, left_tip, height_px)
            if event == "tracking_lost":
                if not self._sent_hover:
                    return None
                cancelled = self._open_press if step.press_id == self._open_press else None
                self._open_press = None
                self._sent_hover = False
                return self._send_touch("tracking_lost", None, cancelled, None, None)
            if left_tip is None or not step.valid:
                return None
            if self._sent_hover and (now - self._last_hover_s) * 1000 < self.hover_interval_ms:
                return None
            self._last_hover_s = now
            self._sent_hover = True
            return self._send_touch("hover", None, None, left_tip, height_px)

    def _send_touch(self, name, zone, press_id, left_tip, height_px):
        self._seq += 1
        x = y = None
        if left_tip is not None:
            x = min(max(left_tip[0] / self.image_size[0], 0.0), 1.0)
            y = min(max(left_tip[1] / self.image_size[1], 0.0), 1.0)
        event = {
            "schema_version": 2, "device_id": self.device_id, "session_id": self.session_id,
            "seq": self._seq, "timestamp_ms": self._wall_ms(), "source": "vision",
            "mode": "surface_touch", "event": name, "zone": zone, "press_id": press_id,
            "x": x, "y": y, "height_px": None if height_px is None else float(height_px),
            "confidence": None,
        }
        self._publish("touch", event)
        return event

    def _publish(self, suffix, payload):
        self.client.publish(self.topic(suffix), json.dumps(payload, allow_nan=False), qos=QOS, retain=False)


def connect(settings: MqttSettings, image_size, hover_interval_ms: float = 100.0) -> TouchPublisher:
    """建立 paho 連線（背景執行緒）並回傳 TouchPublisher。"""
    import paho.mqtt.client as mqtt

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"vision-{uuid.uuid4().hex[:8]}",
                         clean_session=True)
    if settings.username:
        client.username_pw_set(settings.username, settings.password)
    client.reconnect_delay_set(1, 5)
    publisher = TouchPublisher(client, settings.device_id, image_size, hover_interval_ms)

    def on_connect(_client, _userdata, _flags, reason_code, _properties):
        if reason_code.is_failure:
            print(json.dumps({"kind": "mqtt", "status": "connect_failed", "reason": str(reason_code)}), flush=True)
            return
        publisher.on_connected()
        print(json.dumps({"kind": "mqtt", "status": "handshaking", "session_id": publisher.session_id}), flush=True)

    def on_disconnect(_client, _userdata, _flags, reason_code, _properties):
        publisher.on_disconnected()
        print(json.dumps({"kind": "mqtt", "status": "disconnected", "reason": str(reason_code)}), flush=True)

    def on_message(_client, _userdata, message):
        if message.topic == publisher.topic("session/ready") and not message.retain:
            if publisher.on_ready(message.payload):
                print(json.dumps({"kind": "mqtt", "status": "active", "session_id": publisher.session_id}), flush=True)

    client.on_connect, client.on_disconnect, client.on_message = on_connect, on_disconnect, on_message
    client.connect_async(settings.host, settings.port, keepalive=10)
    client.loop_start()
    return publisher

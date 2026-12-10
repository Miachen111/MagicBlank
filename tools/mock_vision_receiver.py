"""暫代 Node-RED 的握手與 v2 驗證接收端，只供 A 測試視覺發送；不送任何設備命令。

以 nodered 帳號連 Broker：收 hello 回 ready（隨機 nonce），收到相符 ack 才啟用 session，
之後逐筆用 check_contract 驗證觸控事件並印出結果。B 的 v2 Node-RED 流程完成後以其為準。

  MQTT_USERNAME=nodered MQTT_PASSWORD=... python3 tools/mock_vision_receiver.py
"""

import json
import os
import secrets
import sys
import time

from check_contract import validate_event, validate_sequence

DEVICE = os.environ.get("GHOSTTOUCH_DEVICE_ID", "desk-01")
BASE = f"ghosttouch/v1/{DEVICE}"


def main():
    import paho.mqtt.client as mqtt

    pending = {}   # session_id -> (nonce, 單調時間)
    active = {"session": None, "events": []}

    def log(**fields):
        print(json.dumps(fields, ensure_ascii=False), flush=True)

    def on_connect(client, _u, _f, reason_code, _p):
        if reason_code.is_failure:
            log(kind="receiver", status="connect_failed", reason=str(reason_code))
            return
        for suffix in ("session/hello", "session/ack", "touch"):
            client.subscribe(f"{BASE}/{suffix}", qos=1)
        log(kind="receiver", status="listening")

    def on_message(client, _u, message):
        if message.retain:
            return log(kind="receiver", rejected="retained message", topic=message.topic)
        try:
            payload = json.loads(message.payload)
        except ValueError:
            return log(kind="receiver", rejected="invalid json", topic=message.topic)
        if not isinstance(payload, dict):
            return log(kind="receiver", rejected="non-object json", topic=message.topic)
        if message.topic == f"{BASE}/session/hello":
            sid = payload.get("session_id")
            if (payload.get("schema_version") != 1 or payload.get("device_id") != DEVICE
                    or payload.get("source") != "vision" or not isinstance(sid, str) or not sid.strip()):
                return log(kind="receiver", rejected="invalid hello", session_id=sid)
            nonce = secrets.token_hex(8)
            pending[sid] = (nonce, time.monotonic())
            client.publish(f"{BASE}/session/ready", json.dumps({
                "schema_version": 1, "device_id": DEVICE, "session_id": sid,
                "source": "vision", "handshake_nonce": nonce, "expires_in_ms": 5000,
                "timestamp_ms": int(time.time() * 1000)}), qos=1, retain=False)
            log(kind="receiver", handshake="ready_sent", session_id=sid)
        elif message.topic == f"{BASE}/session/ack":
            entry = pending.pop(payload.get("session_id"), None)
            if (entry and payload.get("schema_version") == 1 and payload.get("device_id") == DEVICE
                    and payload.get("source") == "vision" and entry[0] == payload.get("handshake_nonce")
                    and time.monotonic() - entry[1] <= 5):
                active.update(session=payload["session_id"], events=[])
                log(kind="receiver", handshake="active", session_id=active["session"])
            else:
                log(kind="receiver", rejected="ack mismatch or expired", session_id=payload.get("session_id"))
        else:
            if payload.get("session_id") != active["session"]:
                return log(kind="receiver", rejected="inactive session", seq=payload.get("seq"))
            try:
                validate_event(payload)
                validate_sequence(active["events"] + [payload])
            except ValueError as exc:
                return log(kind="receiver", rejected=str(exc), event=payload)
            active["events"].append(payload)
            if payload["event"] != "hover":
                log(kind="receiver", accepted=payload["event"], zone=payload["zone"],
                    press_id=payload["press_id"], seq=payload["seq"], height_px=payload["height_px"])

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"mock-receiver-{secrets.token_hex(3)}")
    if os.environ.get("MQTT_USERNAME"):
        client.username_pw_set(os.environ["MQTT_USERNAME"], os.environ.get("MQTT_PASSWORD"))
    client.on_connect, client.on_message = on_connect, on_message
    client.connect(os.environ.get("MQTT_HOST", "127.0.0.1"), int(os.environ.get("MQTT_PORT", "1883")), 10)
    try:
        client.loop_forever()
    except KeyboardInterrupt:
        hovers = sum(e["event"] == "hover" for e in active["events"])
        log(kind="receiver", status="stopped", accepted_events=len(active["events"]), hovers=hovers)


if __name__ == "__main__":
    sys.exit(main())

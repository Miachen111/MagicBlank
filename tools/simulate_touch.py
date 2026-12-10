"""Print one simulated cycle as JSON Lines; no MQTT or GPIO connection."""

import json
import sys
import time
import uuid

from check_contract import validate_event, validate_sequence


def main():
    session = str(uuid.uuid4())
    # (event, zone, press_id, height_px)；height_px 為模擬值，單位是視差像素。
    steps = (
        ("hover", None, None, 72.0), ("touch_down", "left", 1, 1.5),
        ("touch_up", "left", 1, 45.0), ("tracking_lost", None, None, None),
    )
    events = []
    for seq, (name, zone, press_id, height) in enumerate(steps, start=1):
        lost = name == "tracking_lost"
        event = {
            "schema_version": 2, "device_id": "desk-01", "session_id": session,
            "seq": seq, "timestamp_ms": time.time_ns() // 1_000_000,
            "source": "simulated", "mode": "surface_touch", "event": name,
            "zone": zone, "press_id": press_id,
            "x": None if lost else 0.46, "y": None if lost else 0.20,
            "height_px": height, "confidence": None,
        }
        validate_event(event)
        events.append(event)
        print(json.dumps(event, allow_nan=False), flush=True)
    validate_sequence(events)
    print(
        "Simulated data only; no hardware actions executed.", file=sys.stderr
    )


if __name__ == "__main__":
    main()

"""Validate shared examples/config without hardware or third-party packages."""

import json
import math
from pathlib import Path

from check_device_draft import validate_examples as validate_device_draft_examples
from check_session_draft import validate_examples as validate_session_draft_examples

ROOT = Path(__file__).resolve().parents[1]
EVENTS = {"hover", "touch_down", "touch_up", "tracking_lost"}
ZONES = {"left", "right"}
FIELDS = {
    "schema_version", "device_id", "session_id", "seq", "timestamp_ms",
    "source", "mode", "event", "zone", "press_id", "x", "y", "height_px",
    "confidence",
}
ACTIONS = {"light_toggle", "music_control"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value, low=0, high=None):
    return (
        type(value) in (int, float) and math.isfinite(value)
        and value >= low and (high is None or value <= high)
    )


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_event(event):
    require(
        isinstance(event, dict) and set(event) == FIELDS,
        "Unexpected event fields",
    )
    require(
        type(event["schema_version"]) is int and event["schema_version"] == 2,
        "Invalid version",
    )
    for key in ("device_id", "session_id"):
        require(
            isinstance(event[key], str) and bool(event[key].strip()),
            f"Invalid {key}",
        )
    for key, minimum in (("seq", 1), ("timestamp_ms", 0)):
        require(
            type(event[key]) is int and event[key] >= minimum, f"Invalid {key}"
        )
    require(event["source"] in ("vision", "simulated"), "Invalid source")
    require(event["mode"] in ("surface_touch", "pinch"), "Invalid mode")
    require(event["event"] in EVENTS, "Invalid event")
    press_id = event["press_id"]
    require(
        press_id is None or (type(press_id) is int and press_id >= 1),
        "Invalid press_id",
    )
    if event["event"] in ("touch_down", "touch_up"):
        require(event["zone"] in ZONES, "Touch events require zone left/right")
        require(press_id is not None, "Touch events require press_id")
    else:
        require(event["zone"] is None, "Only touch_down/touch_up carry zone")
    if event["event"] == "hover":
        require(press_id is None, "Hover must not carry press_id")
    if event["event"] == "tracking_lost":
        require(
            all(
                event[key] is None
                for key in ("x", "y", "height_px", "confidence")
            ),
            "Lost tracking must clear measurements",
        )
    else:
        require(
            number(event["x"], high=1) and number(event["y"], high=1),
            "Invalid coordinates",
        )
    require(
        event["height_px"] is None or finite(event["height_px"]),
        "Invalid height_px",
    )
    require(
        event["confidence"] is None or number(event["confidence"], high=1),
        "Invalid confidence",
    )


def validate_sequence(events):
    """同一 session：seq 遞增；touch_up／tracking_lost 須對應進行中的按壓。"""
    sessions = {}
    for event in events:
        key = (event["device_id"], event["session_id"])
        state = sessions.setdefault(key, {"seq": 0, "press": None, "zone": None, "last_press": 0})
        require(event["seq"] > state["seq"], "Sequence must increase")
        state["seq"] = event["seq"]
        name = event["event"]
        if name == "touch_down":
            require(state["press"] is None, "touch_down while already pressed")
            require(event["press_id"] > state["last_press"], "press_id must increase")
            state.update(press=event["press_id"], zone=event["zone"], last_press=event["press_id"])
        elif name == "touch_up":
            require(
                event["press_id"] == state["press"] and event["zone"] == state["zone"],
                "touch_up must match the active press_id and zone",
            )
            state.update(press=None, zone=None)
        elif name == "tracking_lost":
            require(event["press_id"] == state["press"], "tracking_lost must carry the active press_id or null")
            state.update(press=None, zone=None)


def validate_buttons(config):
    require(
        type(config.get("schema_version")) is int
        and config["schema_version"] == 2,
        "Invalid button version",
    )
    buttons = config.get("buttons")
    require(
        isinstance(buttons, list) and len(buttons) == 2,
        "Requires exactly two buttons",
    )
    require(
        sorted(b.get("zone") for b in buttons if isinstance(b, dict)) == ["left", "right"],
        "Buttons must cover zones left and right once each",
    )
    for button in buttons:
        require(
            isinstance(button.get("label"), str) and bool(button["label"].strip()),
            "Invalid button label",
        )
        require(button.get("action") in ACTIONS, "Action not in whitelist")
        require(type(button.get("enabled")) is bool, "Invalid enabled flag")
        if button["action"] == "music_control":
            require(
                type(button.get("long_press_ms")) is int and button["long_press_ms"] > 0,
                "music_control requires positive integer long_press_ms",
            )


def main():
    examples = json.loads(
        (ROOT / "shared/events.example.json").read_text(encoding="utf-8")
    )
    require(isinstance(examples, list) and bool(examples), "Missing examples")
    for event in examples:
        validate_event(event)
    validate_sequence(examples)
    validate_buttons(json.loads(
        (ROOT / "shared/buttons.json").read_text(encoding="utf-8")
    ))
    draft_count = validate_device_draft_examples(json.loads(
        (ROOT / "shared/device-messages.draft.example.json").read_text(encoding="utf-8")
    ))
    session_count = validate_session_draft_examples(json.loads(
        (ROOT / "shared/session-handshake.draft.example.json").read_text(encoding="utf-8")
    ))
    print(f"PASS: {len(examples)} v2 example events and two zone buttons")
    print(f"PASS: {draft_count} device draft cases (examples only; pending team review)")
    print(f"PASS: {session_count} session handshake draft cases (examples only; pending team review)")


if __name__ == "__main__":
    main()

"""觸控事件 v2 與按鈕設定的拒收案例。B 端驗證器應對同樣案例得到相同結論。"""

import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_contract import validate_buttons, validate_event, validate_sequence  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = json.loads((ROOT / "shared/events.example.json").read_text(encoding="utf-8"))
BUTTONS = json.loads((ROOT / "shared/buttons.json").read_text(encoding="utf-8"))
HOVER, DOWN, UP, DOWN_RIGHT, LOST = EXAMPLES


def changed(event, **fields):
    result = copy.deepcopy(event)
    result.update(fields)
    return result


class EventTests(unittest.TestCase):
    def test_examples_pass(self):
        for event in EXAMPLES:
            validate_event(event)
        validate_sequence(EXAMPLES)

    def test_rejected_events(self):
        v1_style = changed(DOWN, distance_mm=2.0)
        del v1_style["height_px"]
        cases = {
            "v1 version": changed(DOWN, schema_version=1),
            "v1 fields (distance_mm)": v1_style,
            "extra field": changed(DOWN, extra=1),
            "touch_down without zone": changed(DOWN, zone=None),
            "unknown zone": changed(DOWN, zone="center"),
            "touch_down without press_id": changed(DOWN, press_id=None),
            "hover with zone": changed(HOVER, zone="left"),
            "hover with press_id": changed(HOVER, press_id=1),
            "lost with zone": changed(LOST, zone="right"),
            "lost with coordinates": changed(LOST, x=0.5, y=0.5),
            "lost with height": changed(LOST, height_px=3.0),
            "coordinate out of range": changed(HOVER, x=1.2),
            "non-finite height": changed(DOWN, height_px=float("nan")),
            "boolean press_id": changed(DOWN, press_id=True),
        }
        for name, event in cases.items():
            with self.subTest(name), self.assertRaises(ValueError):
                validate_event(event)

    def test_negative_height_allowed(self):
        validate_event(changed(DOWN, height_px=-4.0))  # 碰桌時可為小負值

    def test_rejected_sequences(self):
        cases = {
            "up with different press_id": [HOVER, DOWN, changed(UP, press_id=9)],
            "up with different zone": [HOVER, DOWN, changed(UP, zone="right")],
            "up without down": [HOVER, changed(UP, seq=2)],
            "double down": [HOVER, DOWN, changed(DOWN_RIGHT, seq=3)],
            "press_id not increasing": [HOVER, DOWN, UP, changed(DOWN_RIGHT, press_id=1)],
            "lost carrying stale press": [HOVER, DOWN, UP, changed(LOST, seq=4, press_id=1)],
            "seq not increasing": [HOVER, changed(DOWN, seq=1)],
        }
        for name, events in cases.items():
            with self.subTest(name), self.assertRaises(ValueError):
                validate_sequence(events)


class ButtonTests(unittest.TestCase):
    def test_config_passes(self):
        validate_buttons(BUTTONS)

    def test_rejected_configs(self):
        def edit(fn):
            config = copy.deepcopy(BUTTONS)
            fn(config)
            return config

        cases = {
            "v1 version": edit(lambda c: c.update(schema_version=1)),
            "duplicate zone": edit(lambda c: c["buttons"][1].update(zone="left")),
            "unknown action": edit(lambda c: c["buttons"][0].update(action="servo_preset")),
            "missing long_press_ms": edit(lambda c: c["buttons"][1].pop("long_press_ms")),
            "three buttons": edit(lambda c: c["buttons"].append(dict(c["buttons"][0]))),
        }
        for name, config in cases.items():
            with self.subTest(name), self.assertRaises(ValueError):
                validate_buttons(config)


if __name__ == "__main__":
    unittest.main()

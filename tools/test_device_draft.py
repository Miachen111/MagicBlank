"""Negative checks for the proposed command/report contract."""
import copy
import json
from pathlib import Path
import unittest

from check_device_draft import validate_examples, validate_pair


class DeviceDraftTests(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / "shared/device-messages.draft.example.json"
        self.document = json.loads(path.read_text(encoding="utf-8"))
        first = self.document["cases"][0]
        self.command, self.state = first["command"], first["state"]

    def test_all_review_examples_are_consistent(self):
        self.assertEqual(validate_examples(self.document), 4)

    def test_wrong_report_identity_is_rejected(self):
        for field in ("command_id", "device_id", "session_id"):
            with self.subTest(field=field):
                with self.assertRaises(ValueError):
                    validate_pair(self.command, {**self.state, field: "another"})

    def test_applied_must_report_the_requested_state(self):
        for value in (False, None, 1, "true"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    validate_pair(self.command, {**self.state, "reported_state": {"led": value}})

    def test_source_types_and_supported_action_are_enforced(self):
        for changes in ({"source": "vision"}, {"value": 1}, {"value": "true"},
                        {"trigger_seq": True}, {"timestamp_ms": True},
                        {"device": "servo"}, {"action": "toggle"}):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    validate_pair({**self.command, **changes}, self.state)

    def test_ui_timeout_and_fake_physical_observation_are_rejected(self):
        for changes in ({"result": "timeout"}, {"observation": "sensor"},
                        {"result": "failed", "error": None},
                        {"result": "rejected", "error": ""}):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    validate_pair(self.command, {**self.state, **changes})

    def test_same_trigger_cannot_create_a_new_command(self):
        document = copy.deepcopy(self.document)
        duplicate = copy.deepcopy(document["cases"][0])
        duplicate["name"] = "another_command_for_the_same_touch"
        duplicate["command"]["command_id"] = "another-command"
        duplicate["state"]["command_id"] = "another-command"
        document["cases"].append(duplicate)
        with self.assertRaises(ValueError):
            validate_examples(document)


if __name__ == "__main__":
    unittest.main()

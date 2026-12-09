"""Unit tests for the v1 session handshake draft validator."""

import copy
import json
import unittest
from pathlib import Path

from check_session_draft import validate_examples, validate_sequence

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = json.loads(
    (ROOT / "shared/session-handshake.draft.example.json").read_text(encoding="utf-8")
)


class SessionDraftTests(unittest.TestCase):
    def test_all_handshake_examples_are_valid(self):
        self.assertEqual(validate_examples(EXAMPLES), 2)

    def test_mismatched_nonce_is_rejected(self):
        case = copy.deepcopy(EXAMPLES["cases"][0])
        case["ack"]["handshake_nonce"] = "wrong-nonce"
        with self.assertRaises(ValueError):
            validate_sequence(case["hello"], case["ready"], case["ack"])

    def test_source_switch_mid_handshake_is_rejected(self):
        case = copy.deepcopy(EXAMPLES["cases"][0])
        case["ack"]["source"] = "simulated"
        with self.assertRaises(ValueError):
            validate_sequence(case["hello"], case["ready"], case["ack"])

    def test_expires_in_ms_must_be_bounded_integer(self):
        case = copy.deepcopy(EXAMPLES["cases"][0])
        case["ready"]["expires_in_ms"] = 0
        with self.assertRaises(ValueError):
            validate_sequence(case["hello"], case["ready"], case["ack"])


if __name__ == "__main__":
    unittest.main()

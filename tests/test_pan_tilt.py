import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, call, patch

from iot.pan_tilt import DEFAULT_CONFIG, drive, main, plan_pulses, rp1_chip


class PanTiltTests(unittest.TestCase):
    def setUp(self):
        self.config = json.loads(DEFAULT_CONFIG.read_text())
        self.gpio = Mock()
        self.gpio.gpiochip_open.return_value = 8

    def test_targets_and_reversed_axis(self):
        self.assertEqual(plan_pulses(self.config, {"pan": 0, "tilt": -10}),
                         {"pan": 1500, "tilt": 1400})
        self.config["tilt"].update(pulse_at_min_us=1600, pulse_at_max_us=1400)
        self.assertEqual(plan_pulses(self.config, {"pan": 10, "tilt": -2.5}),
                         {"pan": 1600, "tilt": 1525})

    def test_reject_invalid_input_before_gpio(self):
        for value in (11, float("inf"), float("nan")):
            with self.subTest(value=value), self.assertRaises(ValueError):
                plan_pulses(self.config, {"pan": 0, "tilt": value})
        self.config["pan"]["pulse_at_min_us"] = 0
        with self.assertRaises(ValueError):
            plan_pulses(self.config, {"pan": 0})

    def test_chip_identification(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for index, name in ((0, b"other"), (4, b"raspberrypi,rp1-gpio")):
                node = root / f"gpiochip{index}" / "of_node"
                node.mkdir(parents=True)
                (node / "compatible").write_bytes(name + b"\0")
            self.assertEqual(rp1_chip(root), 4)

    def test_drive_pins_frequency_and_release(self):
        with patch("iot.pan_tilt.time.sleep") as sleep:
            drive(self.gpio, 4, {"pan": 1500, "tilt": 1480}, 30)
        sleep.assert_called_once_with(30)
        self.assertEqual(self.gpio.tx_servo.call_args_list, [
            call(8, 13, 1500, 50), call(8, 18, 1480, 50),
            call(8, 18, 0, 50), call(8, 13, 0, 50),
        ])
        self.gpio.gpiochip_close.assert_called_once_with(8)

    def test_single_axis_interrupted(self):
        with patch("iot.pan_tilt.time.sleep", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            drive(self.gpio, 0, {"tilt": 1500}, 30)
        self.gpio.gpio_claim_output.assert_called_once_with(8, 18, 0)
        self.gpio.tx_servo.assert_called_with(8, 18, 0, 50)
        self.gpio.gpio_free.assert_called_once_with(8, 18)

    def test_busy_second_pin_and_partial_output_failure(self):
        self.gpio.gpio_claim_output.side_effect = [0, RuntimeError("busy")]
        with self.assertRaises(RuntimeError):
            drive(self.gpio, 0, {"pan": 1500, "tilt": 1500}, 2)
        self.gpio.tx_servo.assert_not_called()
        self.gpio.gpio_free.assert_called_once_with(8, 13)
        self.gpio.gpio_claim_output.side_effect = None
        self.gpio.tx_servo.side_effect = [0, RuntimeError("failed"), 0]
        with self.assertRaises(RuntimeError):
            drive(self.gpio, 0, {"pan": 1500, "tilt": 1500}, 2)
        self.gpio.tx_servo.assert_called_with(8, 13, 0, 50)

    def test_dry_run_skips_hardware(self):
        with patch("iot.pan_tilt.rp1_chip", side_effect=AssertionError), patch("builtins.print"):
            self.assertEqual(main(["--pan", "3", "--tilt", "-2", "--dry-run"]), 0)

import unittest
from unittest.mock import Mock

from iot.servo_press import main, plan, press


def fake_lgpio(line_name="GPIO13"):
    lg = Mock()
    lg.gpiochip_open.return_value = 5
    lg.gpio_get_line_info.return_value = [0, 13, 0, line_name, ""]
    lg.gpio_claim_output.return_value = 0
    lg.tx_servo.return_value = 9
    lg.tx_busy.return_value = 0
    lg.TX_PWM = 0
    return lg


class ServoPressTests(unittest.TestCase):
    def test_plan_rest_press_rest(self):
        self.assertEqual(plan(1200, 1900, 400, 1000), [(1200, 50), (1900, 20), (1200, 50)])

    def test_plan_rejects_unsafe_values(self):
        for args in ((900, 1900, 400, 1000), (1200, 2100, 400, 1000), (1500, 1500, 400, 1000),
                     (1200, 1900, 50, 1000), (1200, 1900, 400, 3000), (float("nan"), 1900, 400, 1000)):
            with self.subTest(args=args), self.assertRaises(ValueError):
                plan(*args)

    def test_press_sends_finite_pulses_then_releases(self):
        lg = fake_lgpio()
        press(lg, 0, 13, plan(1200, 1900, 400, 1000), sleep=lambda _: None)
        sent = [c.args for c in lg.tx_servo.call_args_list]
        self.assertEqual(sent, [(5, 13, 1200, 50, 0, 50), (5, 13, 1900, 50, 0, 20), (5, 13, 1200, 50, 0, 50)])
        lg.gpio_write.assert_called_once_with(5, 13, 0)
        lg.gpio_free.assert_called_once_with(5, 13)
        lg.gpiochip_close.assert_called_once_with(5)

    def test_wrong_line_name_never_outputs(self):
        lg = fake_lgpio(line_name="ID_SDA")
        with self.assertRaisesRegex(RuntimeError, "不是 Pi 4"):
            press(lg, 0, 13, plan(1200, 1900, 400, 1000), sleep=lambda _: None)
        lg.gpio_claim_output.assert_not_called()
        lg.tx_servo.assert_not_called()
        lg.gpiochip_close.assert_called_once_with(5)

    def test_interrupt_still_waits_and_releases(self):
        lg = fake_lgpio()
        lg.tx_busy.side_effect = [1, 0]
        sleep = Mock(side_effect=[KeyboardInterrupt, None])
        with self.assertRaises(KeyboardInterrupt):
            press(lg, 0, 13, plan(1200, 1900, 400, 1000), sleep=sleep)
        self.assertEqual(lg.tx_servo.call_count, 1)
        lg.gpio_write.assert_called_once_with(5, 13, 0)
        lg.gpio_free.assert_called_once_with(5, 13)

    def test_cleanup_timeout_is_failure(self):
        lg = fake_lgpio()
        lg.tx_busy.return_value = 1
        ticks = iter(range(100))
        with self.assertRaisesRegex(RuntimeError, "時限"):
            press(lg, 0, 13, plan(1200, 1900, 400, 1000), sleep=lambda _: None, clock=lambda: next(ticks))
        lg.gpio_free.assert_called_once_with(5, 13)
        lg.gpiochip_close.assert_called_once_with(5)

    def test_main_preview_does_not_touch_gpio(self):
        lg = fake_lgpio()
        self.assertEqual(main(["--rest-us", "1200", "--press-us", "1900"], lg=lg), 0)
        lg.gpiochip_open.assert_not_called()

    def test_main_reports_failure_exit_code(self):
        lg = fake_lgpio()
        lg.gpio_claim_output.side_effect = RuntimeError("GPIO busy")
        self.assertEqual(main(["--rest-us", "1200", "--press-us", "1900", "--execute"], lg=lg), 1)
        self.assertEqual(main(["--rest-us", "1200", "--press-us", "2500"], lg=lg), 2)


if __name__ == "__main__":
    unittest.main()

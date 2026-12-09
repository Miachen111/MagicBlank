"""Pi 5 單顆 MG996R 診斷。只在 BCM 18（實體 12 腳）送出 50 Hz。"""

from contextlib import ExitStack
import time

import lgpio

from .pan_tilt import rp1_chip


def main():
    pin = 18
    chip = rp1_chip()
    print(f"實機 GPIO18 / Pin 12，gpiochip{chip}，後端 {lgpio.__file__}", flush=True)
    with ExitStack() as resources:
        handle = lgpio.gpiochip_open(chip)
        resources.callback(lgpio.gpiochip_close, handle)
        lgpio.gpio_claim_output(handle, pin, 0)
        resources.callback(lgpio.gpio_free, handle, pin)
        resources.callback(lgpio.gpio_write, handle, pin, 0)
        resources.callback(lgpio.tx_servo, handle, pin, 0, 50)
        for pulse_us in (1500, 1450, 1550, 1500):
            lgpio.tx_servo(handle, pin, pulse_us, 50)
            print(f"已提交 {pulse_us} µs，50 Hz，保持 3 秒", flush=True)
            time.sleep(3)
            if not lgpio.tx_busy(handle, pin, lgpio.TX_PWM):
                raise RuntimeError("保持期間結束時 PWM 傳送器已停止。")
    print("測試序列結束，GPIO18 已釋放。請以現場觀察記錄馬達動作。")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit(130)

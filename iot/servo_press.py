"""Pi 4（light-01）MG996R 按一下再回到起點。

由 iot/local/v1-light-device.mjs 的 hardware driver 每次命令呼叫一次；也可手動執行：
    python3 iot/servo_press.py --rest-us 1200 --press-us 1900 --execute
不加 --execute 只印出計畫，不碰 GPIO。

每段都是有限週期的 50 Hz 脈波（lgpio.tx_servo 的 cycles 參數），即使程式中斷，
馬達施力時間也有上限；結束時等待脈波送完、拉低並釋放腳位，不維持持續施力。
程式無法讀回角度、電流或開關是否切換，成功結束只代表訊號已送出。
"""

import argparse
import math
import sys
import time

FREQUENCY_HZ = 50
PULSE_LIMITS_US = (1000, 2000)  # 與 Pi 4 上已實測的 servo_button.py 相同的保守上下限
SEGMENT_LIMITS_MS = (100, 1000)
CLEANUP_TIMEOUT_S = 1.5


def plan(rest_us, press_us, hold_ms, settle_ms):
    """回傳 [(脈寬 µs, 週期數), ...]：起點 → 按壓 → 回起點。"""
    for name, value in (("rest_us", rest_us), ("press_us", press_us)):
        if not (math.isfinite(value) and PULSE_LIMITS_US[0] <= value <= PULSE_LIMITS_US[1]):
            raise ValueError(f"{name} 必須介於 {PULSE_LIMITS_US[0]}～{PULSE_LIMITS_US[1]} µs")
    if rest_us == press_us:
        raise ValueError("rest_us 與 press_us 不可相同")
    for name, value in (("hold_ms", hold_ms), ("settle_ms", settle_ms)):
        if not (math.isfinite(value) and SEGMENT_LIMITS_MS[0] <= value <= SEGMENT_LIMITS_MS[1]):
            raise ValueError(f"{name} 必須介於 {SEGMENT_LIMITS_MS[0]}～{SEGMENT_LIMITS_MS[1]} ms")

    def cycles(ms):
        return math.ceil(ms / 1000 * FREQUENCY_HZ)

    return [(round(rest_us), cycles(settle_ms)),
            (round(press_us), cycles(hold_ms)),
            (round(rest_us), cycles(settle_ms))]


def _checked(result):
    if isinstance(result, int) and result < 0:
        raise RuntimeError(f"lgpio 回傳錯誤 {result}")
    return result


def press(lg, chip, gpio, segments, sleep=time.sleep, clock=time.monotonic):
    handle = _checked(lg.gpiochip_open(chip))
    claimed = False
    try:
        name = _checked(lg.gpio_get_line_info(handle, gpio))[3]
        if name != f"GPIO{gpio}":
            raise RuntimeError(f"gpiochip{chip} 第 {gpio} 線名稱為 {name!r}，不是 Pi 4 排針的 GPIO{gpio}")
        _checked(lg.gpio_claim_output(handle, gpio, 0))
        claimed = True
        for pulse_us, count in segments:
            _checked(lg.tx_servo(handle, gpio, pulse_us, FREQUENCY_HZ, 0, count))
            sleep(count / FREQUENCY_HZ + 0.06)
    finally:
        try:
            if claimed:
                # 本機 lgpio 以零脈寬停止會報 bad PWM micros，所以等有限脈波自然送完。
                deadline = clock() + CLEANUP_TIMEOUT_S
                while lg.tx_busy(handle, gpio, lg.TX_PWM):
                    if clock() >= deadline:
                        raise RuntimeError("GPIO 脈波未在時限內結束")
                    sleep(0.02)
                lg.gpio_write(handle, gpio, 0)
        finally:
            try:
                if claimed:
                    lg.gpio_free(handle, gpio)
            finally:
                lg.gpiochip_close(handle)


def parser():
    p = argparse.ArgumentParser(description="MG996R 按一下再回起點；預設只預覽，加 --execute 才輸出 GPIO。")
    p.add_argument("--gpio", type=int, default=13, help="BCM 編號，預設 13（實體第 33 腳）")
    p.add_argument("--chip", type=int, default=0, help="gpiochip 編號，Pi 4 為 0")
    p.add_argument("--rest-us", type=float, required=True, help="起點脈寬（不碰開關）")
    p.add_argument("--press-us", type=float, required=True, help="按壓脈寬")
    p.add_argument("--hold-ms", type=float, default=400, help="按壓停留時間")
    p.add_argument("--settle-ms", type=float, default=1000, help="起點與回位各自的控制時間")
    p.add_argument("--execute", action="store_true", help="實際輸出 GPIO")
    return p


def main(argv=None, lg=None):
    args = parser().parse_args(argv)
    if not 2 <= args.gpio <= 27:
        print("--gpio 必須是 BCM 2～27", file=sys.stderr)
        return 2
    try:
        segments = plan(args.rest_us, args.press_us, args.hold_ms, args.settle_ms)
    except ValueError as exc:
        print(f"參數錯誤：{exc}", file=sys.stderr)
        return 2
    print(" → ".join(f"{p}µs×{n}" for p, n in segments) + f"（GPIO{args.gpio}，{FREQUENCY_HZ} Hz）", flush=True)
    if not args.execute:
        print("預覽模式，未輸出 GPIO。", flush=True)
        return 0
    try:
        if lg is None:
            import lgpio as lg
        press(lg, args.chip, args.gpio, segments)
    except KeyboardInterrupt:
        print("已中止。", file=sys.stderr)
        return 130
    except Exception as exc:
        print(f"按壓失敗：{exc}", file=sys.stderr)
        return 1
    print("脈波已送完並釋放 GPIO；無法感測是否真的按到開關。", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

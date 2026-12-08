"""Pi 5 上的 MG996R 雲台。角度以各軸自訂的中立方向為基準。"""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import sys
import time


PINS = {"pan": 13, "tilt": 18}  # BCM；排針分別為 33、12。
FREQUENCY_HZ = 50
DEFAULT_CONFIG = Path(__file__).with_name("pan_tilt.json")


def plan_pulses(config, angles):
    """先檢查所有目標，再允許任何一軸開始動作。"""
    pulses = {}
    for axis, degrees in angles.items():
        bounds = config[axis]
        low, high = bounds["min_deg"], bounds["max_deg"]
        start, end = bounds["pulse_at_min_us"], bounds["pulse_at_max_us"]
        values = (low, high, start, end, degrees)
        if not all(type(v) in (int, float) and math.isfinite(v) for v in values):
            raise ValueError(f"{axis} 的角度與脈寬都須為有限數。")
        if not (low < high and 500 <= min(start, end) < max(start, end) <= 2500):
            raise ValueError(f"{axis} 的角度端點或 lgpio 脈寬設定無效。")
        if not low <= degrees <= high:
            raise ValueError(f"{axis} 目標 {degrees:g}° 超出設定範圍 {low:g}～{high:g}°。")
        fraction = (degrees - low) / (high - low)
        pulses[axis] = round(start + fraction * (end - start))
    return pulses


def rp1_chip(sysfs=Path("/sys/bus/gpio/devices")):
    matches = []
    for chip in sysfs.glob("gpiochip*"):
        compatible = chip / "of_node" / "compatible"
        if compatible.is_file() and b"raspberrypi,rp1-gpio" in compatible.read_bytes().split(b"\0"):
            matches.append(int(chip.name.removeprefix("gpiochip")))
    if len(matches) != 1:
        raise RuntimeError("無法唯一辨識 Pi 5 排針的 RP1 GPIO 控制器。")
    return matches[0]


def drive(gpio, chip, pulses, hold_seconds):
    # lgpio 預設在 API 錯誤時拋出例外。先取得全部需要的腳位，再送脈波。
    with ExitStack() as resources:
        handle = gpio.gpiochip_open(chip)
        resources.callback(gpio.gpiochip_close, handle)
        for axis in pulses:
            pin = PINS[axis]
            gpio.gpio_claim_output(handle, pin, 0)
            resources.callback(gpio.gpio_free, handle, pin)
        for axis, pulse in pulses.items():
            pin = PINS[axis]
            gpio.tx_servo(handle, pin, pulse, FREQUENCY_HZ)
            resources.callback(gpio.tx_servo, handle, pin, 0, FREQUENCY_HZ)
        time.sleep(hold_seconds)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pan", type=float, help="水平目標角度（相對中立，度）")
    parser.add_argument("--tilt", type=float, help="俯仰目標角度（相對中立，度）")
    parser.add_argument("--hold", type=float, default=2., metavar="SECONDS", help="維持訊號秒數，預設 2")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="各軸的行程與脈寬設定")
    parser.add_argument("--dry-run", action="store_true", help="只列出目標和脈寬")
    args = parser.parse_args(argv)
    angles = {axis: getattr(args, axis) for axis in PINS if getattr(args, axis) is not None}
    if not angles or not math.isfinite(args.hold) or args.hold < 1 / FREQUENCY_HZ:
        parser.error("請提供 --pan 或 --tilt，--hold 須為至少 0.02 秒的有限值。")
    try:
        pulses = plan_pulses(json.loads(args.config.read_text(encoding="utf-8")), angles)
    except (OSError, KeyError, TypeError, ValueError, OverflowError) as exc:
        parser.error(str(exc))
    mode = "預演" if args.dry_run else "準備輸出"
    for axis, pulse in pulses.items():
        print(f"{mode} {axis} {angles[axis]:g}° → BCM {PINS[axis]}，"
              f"{FREQUENCY_HZ} Hz，{pulse} µs，維持 {args.hold:g} 秒", flush=True)
    if args.dry_run:
        return 0
    try:
        import lgpio
        drive(lgpio, rp1_chip(), pulses, args.hold)
    except KeyboardInterrupt:
        print("已中止角度控制。", file=sys.stderr)
        return 130
    except Exception as exc:
        print(f"雲台控制失敗：{exc}", file=sys.stderr)
        return 1
    print("指定時間結束，已停止脈波並釋放腳位。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

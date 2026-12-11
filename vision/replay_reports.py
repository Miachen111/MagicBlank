"""離線重播 check_arm_view 報告：逐幀套用選區、左右 y 差檢查、height_px 與狀態機。

每份報告視為「先抬手武裝，再保持該姿勢」的一段序列，回報會不會送出 touch_down、落在哪一鍵。
用來在改門檻或重擬合後，以已收的標記資料重新驗收；不開相機。
"""

import argparse
import json
from pathlib import Path

import numpy as np

from .button_preview import DEFAULT_LAYOUT, SIZE, add_zone_arguments, load_layout, zone_shape_from_args
from .table_disparity import DEFAULT_PATH as TABLE_PATH, TableDisparity
from .touch_logic import TouchConfig, TouchStateMachine


def replay(report, zones, table, config, max_dy_deviation, frame_ms=250.0):
    machine = TouchStateMachine(config)
    t = 0.0
    while machine.state != "hover":  # 假設操作前已抬起手
        machine.update(t, "outside", config.exit_px + 1)
        t += 50
    heights, zones_seen, events, rejected = [], [], [], 0
    for row in report["samples"]:
        tips = [row[side]["tip_px"] for side in ("left", "right")]
        zone = zones.classify(tips)
        height = None
        if zone != "lost":
            left, right = tips
            dy = left[1] - right[1]
            if abs(dy - table.vertical_offset_median) <= max_dy_deviation:
                height = (left[0] - right[0]) - table.table_disparity_at(left)
                heights.append(height)
            else:
                rejected += 1
        zones_seen.append(zone)
        step = machine.update(t, zone, height)
        if step.event:
            events.append(f"{step.event}:{step.zone}")
        t += frame_ms
    return dict(
        position=report.get("position"), frames=len(report["samples"]), dy_rejected=rejected,
        zones={z: zones_seen.count(z) for z in sorted(set(zones_seen))},
        height_px=None if not heights else [round(float(np.min(heights)), 1),
                                            round(float(np.median(heights)), 1), round(float(np.max(heights)), 1)],
        events=events,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", nargs="+", type=Path)
    parser.add_argument("--layout", type=Path, default=DEFAULT_LAYOUT)
    parser.add_argument("--table", type=Path, default=TABLE_PATH)
    parser.add_argument("--mapping", type=Path, default=Path("data/stereo_mapping.json"))
    parser.add_argument("--max-dy-deviation", type=float, default=25.0)
    parser.add_argument("--press-ms", type=float, default=TouchConfig().press_ms)
    add_zone_arguments(parser)
    args = parser.parse_args()
    mapping = json.loads(args.mapping.read_text(encoding="utf-8"))
    ids = [mapping[s]["camera_id"] for s in ("left", "right")]
    zones, table = load_layout(args.layout, ids, zone_shape_from_args(args)), TableDisparity.load(args.table, ids, SIZE)
    config = TouchConfig(press_ms=args.press_ms)
    for path in args.reports:
        result = replay(json.loads(path.read_text(encoding="utf-8")), zones, table, config,
                        args.max_dy_deviation)
        print(json.dumps(dict(report=str(path), **result), ensure_ascii=False))


if __name__ == "__main__":
    main()

"""固定機械臂後，在一個指定的操作位置檢查雙目的食指可見性。"""

import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
from tempfile import mkdtemp
import time

import cv2
import numpy as np

from .camera import SourceReadError, StereoCamera
from .hand_tracker import HandTracker


def inspect_eye(image, tracker):
    result = tracker.track(image)
    tip = result.image_xy_pixels
    h, w = image.shape[:2]
    preview = cv2.resize(image, (480, round(h * 480 / w)), interpolation=cv2.INTER_AREA)
    if tip is None:
        return {"tip_px": None, "edge_margin_fraction": None}, preview
    x, y = tip
    margin = min(x / w, (w - 1 - x) / w, y / h, (h - 1 - y) / h)
    cv2.circle(preview, (round(x * 480 / w), round(y * preview.shape[0] / h)), 6, (0, 255, 0), 2)
    return {"tip_px": tip, "edge_margin_fraction": round(margin, 4)}, preview


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--position", default="center", help="食指所在的操作區位置，寫入報告")
    parser.add_argument("--mapping", type=Path, default=Path("data/stereo_mapping.json"))
    parser.add_argument("--model", type=Path, default=Path("models/hand_landmarker.task"))
    args = parser.parse_args()
    out = Path(mkdtemp(dir="data", prefix="arm-view-"))
    print(out, flush=True)
    rows = []
    discarded = Counter()
    target = 10
    capture_error = None
    with ExitStack() as stack:
        trackers = [stack.enter_context(HandTracker(args.model)) for _ in range(2)]
        camera = stack.enter_context(StereoCamera(args.mapping, 1640, 1232, 30, 10))
        start = time.monotonic()
        next_sample = start + 0.5
        while time.monotonic() - start < 12 and len(rows) < target:
            try:
                pair = camera.read_pair()
            except SourceReadError as exc:
                capture_error = str(exc)
                break
            if not pair.valid:
                discarded[pair.discard_reason] += 1
                continue
            oldest = min(pair.left.host_received_monotonic_ns, pair.right.host_received_monotonic_ns) / 1e9
            if oldest < next_sample:
                continue
            next_sample = oldest + 0.25
            previews = []
            row = {"pair_id": pair.pair_id, "delta_ms": pair.delta_ms}
            for side, eye, tracker in zip(("left", "right"), (pair.left, pair.right), trackers):
                row[side], preview = inspect_eye(eye.image_bgr, tracker)
                previews.append(preview)
            filename = f"pair-{pair.pair_id}.jpg"
            if not cv2.imwrite(str(out / filename), np.hstack(previews)):
                raise OSError(f"無法寫入 {filename}")
            rows.append(dict(row, preview=filename))
    both = sum(all(row[s]["tip_px"] is not None for s in ("left", "right")) for row in rows)
    report = dict(position=args.position, target_pairs=target, sampled_pairs=len(rows),
                  both_visible_pairs=both, discarded_events=dict(discarded),
                  capture_error=capture_error, samples=rows)
    (out / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"{args.position}：取得 {len(rows)}/{target} 對，雙眼同時辨識食指 {both} 對。")
    if capture_error:
        print(capture_error)
    return 0 if len(rows) == both == target else 1


if __name__ == "__main__":
    raise SystemExit(main())

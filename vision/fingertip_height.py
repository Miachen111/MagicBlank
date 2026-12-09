"""Pi 單指雙目高度診斷，逐筆輸出 JSON 到終端機。"""

import argparse
from contextlib import ExitStack
from dataclasses import asdict, dataclass
import json
import math
from pathlib import Path
import time

import cv2
import numpy as np

from .calibration_data import load_calibration
from .camera import StereoCamera
from .stereo_pairing import FramePair


@dataclass(frozen=True)
class Reading:
    status: str
    reason: str | None = None
    pair_id: int | None = None
    height_mm: float | None = None
    xyz_mm: tuple[float, float, float] | None = None


@dataclass(frozen=True)
class TablePlane:
    normal: np.ndarray
    offset_mm: float

    @classmethod
    def load(cls, path: Path, calibration_id: str) -> "TablePlane":
        plane = json.loads(path.read_text(encoding="utf-8"))
        if (
            plane["schema_version"] != 1
            or plane["frame"] != "rectified_left"
            or plane["calibration_id"] != calibration_id
        ):
            raise ValueError("桌面平面版本、座標系或 calibration_id 不符。")
        normal = np.asarray(plane["normal"], dtype=np.float64)
        offset = float(plane["offset_mm"])
        length = float(np.linalg.norm(normal))
        if (
            normal.shape != (3,) or not math.isfinite(length) or length <= 0
            or not math.isfinite(offset) or offset <= 0
        ):
            raise ValueError("平面需有限非零法向量，且左相機原點須在桌面正側。")
        return cls(normal / length, offset / length)


@dataclass
class HeightEstimator:
    metadata: dict
    matrices: dict
    plane: TablePlane
    max_epipolar_px: float
    min_disparity_px: float

    def __post_init__(self):
        if self.metadata["left_right_order"] != ["left", "right"]:
            raise ValueError("校正檔左右順序不符。")
        for side in ("left", "right"):
            geometry = self.metadata["geometry"][side]
            if not geometry or geometry.get("main") is None or geometry.get("scaler_crop") is None:
                raise ValueError(f"校正檔缺少 {side} 的影像幾何。")
        p2 = self.matrices["P2"]
        if p2[0, 3] == 0 or abs(p2[1, 3]) > abs(p2[0, 3]) * 1e-6:
            raise ValueError("此入口需要水平校直的雙目校正。")
        for limit in (self.max_epipolar_px, self.min_disparity_px):
            if not math.isfinite(limit) or limit <= 0:
                raise ValueError("像素品質門檻須為有限正數。")
        self.max_age_ms = self.metadata["capture"].get("max_age_ms", 500.0)
        if not math.isfinite(self.max_age_ms) or self.max_age_ms <= 0:
            raise ValueError("影格有效時間須為有限正數。")

    def measure(self, pair: FramePair, left_tracker, right_tracker) -> Reading:
        trackers = {"left": left_tracker, "right": right_tracker}
        return self._measure(pair, lambda side, eye: trackers[side].track(eye.image_bgr).image_xy_normalized)

    def measure_detected(self, pair: FramePair, tips: dict) -> Reading:
        """重用該對原圖已偵測的正規化指尖座標，沿用相同的幾何與時效檢查。"""
        return self._measure(pair, lambda side, eye: tips.get(side))

    def _measure(self, pair, tip_for_eye):
        def invalid(reason):
            return Reading("invalid", reason, pair.pair_id)

        if not pair.valid or pair.left is None or pair.right is None:
            return invalid(pair.discard_reason or "配對失敗")
        size = self.metadata["image_size"]
        rectified = []
        for side, index, eye in (
            ("left", 1, pair.left), ("right", 2, pair.right)
        ):
            if (
                eye.camera_id != self.metadata[f"{side}_camera_id"]
                or list(eye.image_size) != size
                or eye.metadata.get("geometry") != self.metadata["geometry"][side]
            ):
                return invalid(f"{side} 相機或影像幾何與校正不符")
            tip = tip_for_eye(side, eye)
            if tip is None:
                return invalid(f"{side} 食指追蹤遺失")
            # 保留次像素座標。Landmark 來自原圖，要先去畸變再投影到校直影像。
            raw = (np.asarray(tip, dtype=np.float64) * size).reshape(1, 1, 2)
            xy = cv2.undistortPoints(
                raw, self.matrices[f"K{index}"], self.matrices[f"D{index}"],
                R=self.matrices[f"R{index}"], P=self.matrices[f"P{index}"],
            ).reshape(2)
            x, y, width, height = self.metadata[f"valid_roi_{side}"]
            if not (x <= xy[0] < x + width and y <= xy[1] < y + height):
                return invalid(f"{side} 指尖在校直有效區外")
            rectified.append(xy)

        left, right = rectified
        if abs(left[1] - right[1]) > self.max_epipolar_px:
            return invalid("左右指尖的校直縱座標差過大")
        p1, p2 = self.matrices["P1"], self.matrices["P2"]
        disparity = (left[0] - p1[0, 2]) - (right[0] - p2[0, 2])
        if abs(disparity) < self.min_disparity_px:
            return invalid("視差過小")
        point = cv2.triangulatePoints(p1, p2, left.reshape(2, 1), right.reshape(2, 1)).ravel()
        if not np.isfinite(point).all() or abs(point[3]) <= np.finfo(float).eps:
            return invalid("三角化退化")
        point /= point[3]
        if p1[2] @ point <= 0 or p2[2] @ point <= 0:
            return invalid("三角化點在鏡頭後方")
        xyz = point[:3]
        height = float(self.plane.normal @ xyz + self.plane.offset_mm)
        if not math.isfinite(height):
            return invalid("高度非有限數")
        oldest = min(pair.left.host_received_monotonic_ns, pair.right.host_received_monotonic_ns)
        if time.monotonic_ns() - oldest > self.max_age_ms * 1_000_000:
            return invalid("指尖推論完成時影格已過期")
        return Reading("ok", pair_id=pair.pair_id, height_mm=height, xyz_mm=tuple(map(float, xyz)))


def emit(reading: Reading):
    print(json.dumps(asdict(reading), ensure_ascii=False, allow_nan=False), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Pi 雙目食指到桌面的帶符號高度（mm），Ctrl+C 結束")
    parser.add_argument("--calibration", type=Path, default=Path("data/stereo-calibration.npz"))
    parser.add_argument("--plane", type=Path, default=Path("data/table-plane.json"))
    parser.add_argument("--mapping", type=Path, default=Path("data/stereo_mapping.json"))
    parser.add_argument("--model", type=Path, default=Path("models/hand_landmarker.task"))
    parser.add_argument("--max-epipolar-px", type=float, default=2.0)
    parser.add_argument("--min-disparity-px", type=float, default=2.0)
    args = parser.parse_args()
    try:
        missing = [str(p) for p in (args.calibration, args.plane) if not p.is_file()]
        if missing:
            emit(Reading("uncalibrated", "尚未校正，缺少 " + "、".join(missing)))
            return 2
        meta, matrices = load_calibration(args.calibration)
        plane = TablePlane.load(args.plane, meta["calibration_id"])
        estimator = HeightEstimator(meta, matrices, plane, args.max_epipolar_px, args.min_disparity_px)
        from .hand_tracker import HandTracker

        capture = meta["capture"]
        with ExitStack() as stack:
            left_tracker = stack.enter_context(HandTracker(args.model))
            right_tracker = stack.enter_context(HandTracker(args.model))
            camera = stack.enter_context(StereoCamera(
                args.mapping, *meta["image_size"], fps=capture["requested_fps"],
                max_pair_delta_ms=capture["max_pair_delta_ms"], max_age_ms=estimator.max_age_ms,
            ))
            while True:
                pair = camera.read_pair()
                emit(estimator.measure(pair, left_tracker, right_tracker))
    except KeyboardInterrupt:
        emit(Reading("stopped", "已停止量測"))
        return 0
    except Exception as exc:
        emit(Reading("invalid", str(exc)))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

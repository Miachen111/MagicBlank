"""未校直雙目的桌面視差平面：以碰桌樣本擬合，輸出指尖「高出桌面」的視差像素。

這是相對量，單位是原圖像素，不是毫米；只在擬合時的相機、解析度與支架姿態下有效。
桌面在左右原圖的水平座標差（視差）近似為左眼影像座標的線性函數：
    table_disparity(x, y) = a * x + b * y + c
指尖視差減去同位置的桌面視差即為 height_px：碰桌約為 0，抬起越高值越大。
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import math
from pathlib import Path

import numpy as np

SCHEMA_VERSION = 1
DEFAULT_PATH = Path("data/table-disparity.json")


@dataclass(frozen=True)
class StereoTip:
    """同一對影像中左右眼的指尖原圖像素座標。"""

    left: tuple[float, float]
    right: tuple[float, float]

    @property
    def disparity(self) -> float:
        return self.left[0] - self.right[0]

    @property
    def vertical_offset(self) -> float:
        return self.left[1] - self.right[1]


@dataclass(frozen=True)
class TableDisparity:
    coefficients: tuple[float, float, float]
    camera_ids: list[str]
    image_size: list[int]
    vertical_offset_median: float
    sources: list[str]

    def table_disparity_at(self, left_xy) -> float:
        a, b, c = self.coefficients
        return a * left_xy[0] + b * left_xy[1] + c

    def height_px(self, tip: StereoTip) -> float:
        return tip.disparity - self.table_disparity_at(tip.left)

    def vertical_offset_ok(self, tip: StereoTip, tolerance_px: float) -> bool:
        """左右 y 差偏離常態時，多半是其中一眼抓錯點，該幀視差不可信。"""
        return abs(tip.vertical_offset - self.vertical_offset_median) <= tolerance_px

    def to_json(self) -> dict:
        return {
            "schema_version": SCHEMA_VERSION,
            "kind": "unrectified_table_disparity_plane",
            "unit": "raw_image_px",
            "coefficients": list(self.coefficients),
            "camera_ids": self.camera_ids,
            "image_size": self.image_size,
            "vertical_offset_median": self.vertical_offset_median,
            "sources": self.sources,
        }

    @classmethod
    def load(cls, path: Path, camera_ids: list[str], image_size) -> "TableDisparity":
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if data.get("schema_version") != SCHEMA_VERSION or data.get("unit") != "raw_image_px":
            raise ValueError("桌面視差檔版本或單位不符")
        if data["camera_ids"] != list(camera_ids) or data["image_size"] != list(image_size):
            raise ValueError("桌面視差檔與目前相機或解析度不符，請重新擬合")
        coefficients = tuple(float(v) for v in data["coefficients"])
        offset = float(data["vertical_offset_median"])
        if len(coefficients) != 3 or not all(map(math.isfinite, (*coefficients, offset))):
            raise ValueError("桌面視差係數須為三個有限數")
        return cls(coefficients, list(data["camera_ids"]), list(data["image_size"]), offset,
                   list(data.get("sources", [])))


def report_tips(report: dict) -> list[StereoTip]:
    """取出 check_arm_view 報告中兩眼都有指尖的樣本。"""
    tips = []
    for row in report["samples"]:
        left, right = row["left"]["tip_px"], row["right"]["tip_px"]
        if left is not None and right is not None:
            tips.append(StereoTip(tuple(map(float, left)), tuple(map(float, right))))
    return tips


def report_median(tips: list[StereoTip]) -> tuple[float, float, float, float]:
    """回傳 (左眼 x, 左眼 y, 視差, 左右 y 差) 的中位數，降低單幀錯點影響。"""
    rows = np.array([[t.left[0], t.left[1], t.disparity, t.vertical_offset] for t in tips])
    return tuple(float(v) for v in np.median(rows, axis=0))


def fit_plane(points) -> tuple[float, float, float]:
    points = np.asarray(points, dtype=float)
    if len(points) < 3:
        raise ValueError("至少需要三個碰桌位置")
    design = np.c_[points[:, 0], points[:, 1], np.ones(len(points))]
    if np.linalg.matrix_rank(design) < 3:
        raise ValueError("碰桌位置共線，無法決定平面；請在操作區前後左右分散取點")
    coefficients, *_ = np.linalg.lstsq(design, points[:, 2], rcond=None)
    return tuple(float(v) for v in coefficients)


def fit_reports(paths: list[Path], camera_ids: list[str], image_size, min_pairs: int = 5):
    """每份碰桌報告取中位數作一個平面點；回傳 (平面, 逐點診斷)。"""
    points, used = [], []
    for path in paths:
        tips = report_tips(json.loads(Path(path).read_text(encoding="utf-8")))
        if len(tips) < min_pairs:
            raise ValueError(f"{path} 只有 {len(tips)} 對雙眼指尖，少於 {min_pairs}；請重拍或不要納入")
        points.append(report_median(tips))
        used.append(str(path))
    points = np.asarray(points)
    coefficients = fit_plane(points[:, :3])
    diagnostics = []
    for i, (x, y, disparity, _) in enumerate(points):
        others = np.delete(points[:, :3], i, axis=0)
        loo = fit_plane(others) if len(others) >= 3 else None
        diagnostics.append({
            "source": used[i],
            "left_xy": [x, y],
            "fit_residual_px": disparity - (coefficients[0] * x + coefficients[1] * y + coefficients[2]),
            "leave_one_out_px": None if loo is None else disparity - (loo[0] * x + loo[1] * y + loo[2]),
        })
    plane = TableDisparity(coefficients, list(camera_ids), list(image_size),
                           float(np.median(points[:, 3])), used)
    return plane, diagnostics


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("reports", nargs="+", type=Path, help="碰桌位置的 check_arm_view report.json")
    parser.add_argument("--mapping", type=Path, default=Path("data/stereo_mapping.json"))
    parser.add_argument("--out", type=Path, default=DEFAULT_PATH)
    parser.add_argument("--size", type=int, nargs=2, default=(1640, 1232), metavar=("W", "H"))
    parser.add_argument("--force", action="store_true", help="覆寫既有輸出檔")
    args = parser.parse_args()
    mapping = json.loads(args.mapping.read_text(encoding="utf-8"))
    ids = [mapping[side]["camera_id"] for side in ("left", "right")]
    plane, diagnostics = fit_reports(args.reports, ids, args.size)
    for row in diagnostics:
        loo = row["leave_one_out_px"]
        print(f"{row['source']}: 擬合殘差 {row['fit_residual_px']:+.1f} px，"
              f"留一法 {'—' if loo is None else f'{loo:+.1f}'} px")
    a, b, c = plane.coefficients
    print(f"桌面視差 ≈ {a:.4f}·x {b:+.4f}·y {c:+.1f}；左右 y 差中位數 {plane.vertical_offset_median:.1f} px")
    if args.out.exists() and not args.force:
        raise SystemExit(f"{args.out} 已存在；確認要取代時加 --force")
    args.out.write_text(json.dumps(plane.to_json(), indent=2, ensure_ascii=False), encoding="utf-8")
    print(args.out)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit(str(exc))

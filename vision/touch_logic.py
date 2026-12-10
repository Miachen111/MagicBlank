"""雙按鈕視覺判斷：雙眼選區＋以「高出桌面」視差判斷按壓的時間狀態機。

不依賴相機或 MediaPipe，可直接以逐幀序列測試。按鈕只稱 left／right，
功能（燈、音樂）由網頁與 IoT 層映射，視覺端不知道按鈕用途。
"""

from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np

BUTTONS = ("left", "right")


@dataclass(frozen=True)
class ZoneShape:
    """選區形狀；長度都以「該眼兩鍵中心距離 D」為單位，換相機距離時不必改數字。

    circle：每鍵一個半徑 radius·D 的圓（2026-12-09 原設計，radius 預設 0.25）。
    band：沿兩鍵中心連線切成「左鍵｜中間空白帶｜右鍵」三段，左右兩段為長方形：
      中間空白帶寬 gap·D，中心在 Zones 的 gap_center（未教中間線時為兩鍵中點）；
      每鍵向外延伸到中心外 outer·D；垂直連線方向上下各 half_height·D。
      outer、half_height 預設為無限大＝延伸到畫面邊界（2026-12-10 操作者決定：
      空白帶兩側全部算按鍵，展示時只需避免點在正中間）。
    """

    kind: str = "band"
    radius: float = 0.25
    gap: float = 0.5
    outer: float = math.inf
    half_height: float = math.inf

    def __post_init__(self):
        if self.kind not in ("circle", "band"):
            raise ValueError("選區形狀只能是 circle 或 band")
        if not all(math.isfinite(v) and v >= 0 for v in (self.radius, self.gap)):
            raise ValueError("圓形半徑與空白帶寬必須是非負有限數")
        if not all(not math.isnan(v) and v >= 0 for v in (self.outer, self.half_height)):
            raise ValueError("延伸範圍必須是非負數（inf＝到畫面邊界）")
        if self.kind == "circle" and not 0 < self.radius < 0.5:
            raise ValueError("圓形半徑需介於 0 與 0.5 之間，兩圓才不會重疊")
        if self.kind == "band" and (self.gap >= 1 or self.half_height <= 0):
            raise ValueError("空白帶寬需小於兩鍵中心距離，上下範圍需大於 0")


class Zones:
    """每眼各有 left／right 兩個選區（圓形或三段長方形）；兩眼都落在同一鍵才算命中。"""

    def __init__(self, centers, image_size, shape: ZoneShape = ZoneShape(), gap_center=None):
        # centers[eye][button] = (x, y)；eye 0 為左眼、1 為右眼。
        self.centers = np.asarray(centers, dtype=float)
        self.image_size = tuple(image_size)
        self.shape = shape
        if self.centers.shape != (2, 2, 2) or not np.isfinite(self.centers).all():
            raise ValueError("雙眼的左、右鍵中心格式錯誤")
        if np.any(self.centers < 0) or np.any(self.centers >= self.image_size):
            raise ValueError("按鈕中心超出影像")
        self.axis = self.centers[:, 1] - self.centers[:, 0]  # 每眼由左鍵中心指向右鍵中心
        self.spacing = np.linalg.norm(self.axis, axis=1)
        if np.any(self.spacing < 4):
            raise ValueError("兩鍵中心無法分辨")
        self.radius = self.spacing * shape.radius  # 圓形模式的每眼半徑（像素）
        # 中間空白帶中心在連線上的位置（0＝左鍵中心、1＝右鍵中心），每眼一個值。
        self.gap_center = np.full(2, 0.5) if gap_center is None else np.asarray(gap_center, dtype=float)
        if self.gap_center.shape != (2,) or not np.isfinite(self.gap_center).all():
            raise ValueError("中間線位置格式錯誤")
        if shape.kind == "band" and (np.any(self.gap_center - shape.gap / 2 <= 0)
                                     or np.any(self.gap_center + shape.gap / 2 >= 1)):
            raise ValueError("中間空白帶蓋到按鈕中心；請縮小空白帶寬或重新教中間線")

    def along(self, eye: int, tip) -> float:
        """指尖投影在兩鍵中心連線上的位置：0＝左鍵中心，1＝右鍵中心。"""
        offset = np.asarray(tip, dtype=float) - self.centers[eye, 0]
        return float(offset @ self.axis[eye]) / self.spacing[eye] ** 2

    def _eye_zone(self, eye: int, tip) -> str | None:
        offset = np.asarray(tip, dtype=float) - self.centers[eye, 0]
        if self.shape.kind == "circle":
            for i, name in enumerate(BUTTONS):
                if np.linalg.norm(np.asarray(tip, dtype=float) - self.centers[eye, i]) <= self.radius[eye]:
                    return name
            return None
        along = self.along(eye, tip)
        across = abs(float(offset[0] * self.axis[eye, 1] - offset[1] * self.axis[eye, 0])) / self.spacing[eye] ** 2
        s, mid = self.shape, self.gap_center[eye]
        if across > s.half_height:
            return None
        if -s.outer <= along < mid - s.gap / 2:
            return "left"
        if mid + s.gap / 2 < along <= 1 + s.outer:
            return "right"
        return None

    def classify(self, tips) -> str:
        """tips = (左眼 xy, 右眼 xy)；回傳 left／right／outside／lost。"""
        if any(tip is None for tip in tips):
            return "lost"
        names = {self._eye_zone(eye, tip) for eye, tip in enumerate(tips)}
        return names.pop() if len(names) == 1 and None not in names else "outside"

    def outlines(self, eye: int) -> list[np.ndarray]:
        """band 模式每鍵的四個角點（原圖像素），供預覽畫框；無限延伸時以遠超出畫面的點代替。"""
        s, c0, u = self.shape, self.centers[eye, 0], self.axis[eye]
        far = 4 * max(self.image_size) / self.spacing[eye]
        outer, half = min(s.outer, far), min(s.half_height, far)
        n = np.array([-u[1], u[0]])  # 與連線垂直，長度同 D
        mid = self.gap_center[eye]
        spans = ((-outer, mid - s.gap / 2), (mid + s.gap / 2, 1 + outer))
        return [np.array([c0 + a * u + h * n for a, h in ((lo, -half), (hi, -half), (hi, half), (lo, half))])
                for lo, hi in spans]

    @classmethod
    def teach(cls, samples_by_button, image_size) -> "Zones":
        """samples_by_button = [左鍵樣本, 右鍵樣本]，每筆樣本為 (左眼 xy, 右眼 xy)。

        以較嚴格的圓形範圍檢查樣本是否集中；存檔只存中心，形狀在執行時選。
        """
        arrays = []
        for name, rows in zip(BUTTONS, samples_by_button):
            if len(rows) < 3:
                raise ValueError(f"{name} 至少需要三對雙眼指尖")
            arrays.append(np.asarray(rows, dtype=float))
        zones = cls(np.stack([np.median(rows, axis=0) for rows in arrays], axis=1), image_size,
                    ZoneShape(kind="circle"))
        for name, rows in zip(BUTTONS, arrays):
            missed = sum(zones.classify(row) != name for row in rows)
            if missed:
                raise ValueError(f"{name} 有 {missed} 筆樣本落在按鈕範圍外，請固定手勢重新採樣")
        return zones


@dataclass(frozen=True)
class TouchConfig:
    """單位：height 為原圖視差像素（非毫米），時間為毫秒。依據見 vision/README.md。"""

    enter_px: float = 15.0
    exit_px: float = 30.0
    below_px: float = -25.0
    press_ms: float = 100.0
    release_ms: float = 80.0
    lost_tolerance_ms: float = 200.0

    def __post_init__(self):
        values = (self.enter_px, self.exit_px, self.below_px, self.press_ms,
                  self.release_ms, self.lost_tolerance_ms)
        if not all(map(math.isfinite, values)):
            raise ValueError("觸控設定須為有限數")
        if not self.below_px < self.enter_px < self.exit_px:
            raise ValueError("須滿足 below < enter < exit")
        if min(self.press_ms, self.release_ms, self.lost_tolerance_ms) < 0:
            raise ValueError("時間設定不可為負")


@dataclass(frozen=True)
class Step:
    state: str            # need_release／hover／candidate／pressed／blocked
    event: str | None     # touch_down／touch_up／tracking_lost；其餘幀為 None
    zone: str | None      # 按壓鎖定的鍵；touch_down／touch_up／按住期間有值
    press_id: int | None
    valid: bool           # 本幀位置與高度是否可信


class TouchStateMachine:
    """
    need_release：啟動或遺失後，須先抬起（> exit 持續 release_ms）才可武裝。
    hover：低於 enter 且在 left／right 內 → candidate；在空隙或越界碰桌 → blocked。
    candidate：同一鍵持續低於 enter 達 press_ms → pressed，送一次 touch_down。
    pressed：鎖定該鍵；滑到別處不重送；抬起持續 release_ms → touch_up。
    blocked：在空隙碰桌或候選期間換鍵，抬起前不觸發任何鍵。
    無效幀（遺失、高度無效或低於 below）連續超過 lost_tolerance_ms → tracking_lost。
    """

    def __init__(self, config: TouchConfig = TouchConfig()):
        self.config = config
        self.state = "need_release"
        self.locked_zone: str | None = None
        self.press_id: int | None = None
        self._press_counter = 0
        self._candidate_since: float | None = None
        self._release_since: float | None = None
        self._invalid_since: float | None = None
        self._lost_reported = True  # 啟動視同遺失，不另送 tracking_lost

    def _step(self, event=None, valid=True) -> Step:
        zone = self.locked_zone if self.state in ("candidate", "pressed") else None
        return Step(self.state, event, zone, self.press_id, valid)

    def update(self, t_ms: float, zone: str, height_px: float | None) -> Step:
        c = self.config
        valid = (
            zone != "lost" and height_px is not None and math.isfinite(height_px)
            and height_px >= c.below_px
        )
        if not valid:
            return self._invalid(t_ms)
        self._invalid_since = None
        self._lost_reported = False

        if self.state in ("need_release", "pressed", "blocked"):
            if height_px > c.exit_px:
                if self._release_since is None:
                    self._release_since = t_ms
                if t_ms - self._release_since >= c.release_ms:
                    previous, zone_was, press_was = self.state, self.locked_zone, self.press_id
                    self._to_hover()
                    if previous == "pressed":
                        return Step("hover", "touch_up", zone_was, press_was, True)
            else:
                self._release_since = None
            return self._step()

        if self.state == "candidate":
            if height_px >= c.enter_px:
                self._to_hover()
            elif zone != self.locked_zone:
                self._to_blocked()
            elif t_ms - self._candidate_since >= c.press_ms:
                self.state = "pressed"
                self._press_counter += 1
                self.press_id = self._press_counter
                return self._step("touch_down")
            return self._step()

        # hover
        if height_px < c.enter_px:
            if zone in BUTTONS:
                self.state, self.locked_zone, self._candidate_since = "candidate", zone, t_ms
                if c.press_ms == 0:
                    return self.update(t_ms, zone, height_px)
            else:
                self._to_blocked()
        return self._step()

    def _invalid(self, t_ms):
        if self._invalid_since is None:
            self._invalid_since = t_ms
        if self.state == "candidate":
            self._to_hover()  # 候選需要連續有效資料才能確認
        self._release_since = None
        if t_ms - self._invalid_since < self.config.lost_tolerance_ms:
            return self._step(valid=False)
        event = None if self._lost_reported else "tracking_lost"
        # tracking_lost 帶被取消的 press_id（規格書第 8 章），不執行設備動作。
        cancelled = self.press_id if self.state == "pressed" else None
        self._lost_reported = True
        self.state, self.locked_zone, self.press_id = "need_release", None, None
        self._candidate_since = None
        return Step("need_release", event, None, cancelled, False)

    def _to_hover(self):
        self.state, self.locked_zone, self.press_id = "hover", None, None
        self._candidate_since = self._release_since = None

    def _to_blocked(self):
        self.state, self.locked_zone, self.press_id = "blocked", None, None
        self._candidate_since = self._release_since = None

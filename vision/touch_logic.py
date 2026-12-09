"""雙按鈕視覺判斷：雙眼選區＋以「高出桌面」視差判斷按壓的時間狀態機。

不依賴相機或 MediaPipe，可直接以逐幀序列測試。按鈕只稱 left／right，
功能（燈、音樂）由網頁與 IoT 層映射，視覺端不知道按鈕用途。
"""

from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np

BUTTONS = ("left", "right")


class Zones:
    """每眼各有 left／right 兩個圓形選區；兩眼都落在同一鍵才算命中。"""

    def __init__(self, centers, image_size):
        # centers[eye][button] = (x, y)；eye 0 為左眼、1 為右眼。
        self.centers = np.asarray(centers, dtype=float)
        self.image_size = tuple(image_size)
        if self.centers.shape != (2, 2, 2) or not np.isfinite(self.centers).all():
            raise ValueError("雙眼的左、右鍵中心格式錯誤")
        if np.any(self.centers < 0) or np.any(self.centers >= self.image_size):
            raise ValueError("按鈕中心超出影像")
        # 半徑取兩鍵中心距離的四分之一，兩圓之間留出半個間距的空隙。
        self.radius = np.linalg.norm(self.centers[:, 1] - self.centers[:, 0], axis=1) / 4
        if np.any(self.radius < 1):
            raise ValueError("兩鍵中心無法分辨")

    def classify(self, tips) -> str:
        """tips = (左眼 xy, 右眼 xy)；回傳 left／right／outside／lost。"""
        if any(tip is None for tip in tips):
            return "lost"
        distances = np.linalg.norm(self.centers - np.asarray(tips, dtype=float)[:, None, :], axis=2)
        for i, name in enumerate(BUTTONS):
            if np.all(distances[:, i] <= self.radius):
                return name
        return "outside"

    @classmethod
    def teach(cls, samples_by_button, image_size) -> "Zones":
        """samples_by_button = [左鍵樣本, 右鍵樣本]，每筆樣本為 (左眼 xy, 右眼 xy)。"""
        arrays = []
        for name, rows in zip(BUTTONS, samples_by_button):
            if len(rows) < 3:
                raise ValueError(f"{name} 至少需要三對雙眼指尖")
            arrays.append(np.asarray(rows, dtype=float))
        zones = cls(np.stack([np.median(rows, axis=0) for rows in arrays], axis=1), image_size)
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

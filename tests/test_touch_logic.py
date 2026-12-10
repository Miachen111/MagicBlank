"""雙按鈕選區、桌面視差平面與按壓狀態機；不需要相機或 MediaPipe。

高度數值取自 2026-12-09 實測的 height_px 範圍（見 docs/TESTING.md）：
碰桌單幀約 -9～+8，偶發 +18；右鍵懸空 1 cm 約 +10～+36；懸空 3 cm 約 +52 以上。
"""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from vision.table_disparity import StereoTip, TableDisparity, fit_plane, fit_reports
from vision.touch_logic import TouchConfig, TouchStateMachine, Zones, ZoneShape

SIZE = (1640, 1232)
TOUCH, HOVER1, HOVER3 = 2.0, 25.0, 80.0


class ZoneTests(unittest.TestCase):
    def setUp(self):
        # 2026-12-09 左鍵、右鍵碰桌中位數（左眼, 右眼）。
        self.zones = Zones([[[753, 249], [1048, 354]], [[511, 300], [832, 404]]], SIZE)

    def test_both_eyes_must_agree(self):
        for tips, expected in (
            ([(753, 249), (511, 300)], "left"),
            ([(1048, 354), (832, 404)], "right"),
            ([(900, 300), (670, 352)], "outside"),   # 兩鍵中間空隙
            ([(753, 249), (832, 404)], "outside"),   # 兩眼意見不同
            ([(753, 249), None], "lost"),
        ):
            self.assertEqual(self.zones.classify(tips), expected)

    def test_circle_shape_keeps_original_behaviour(self):
        circle = Zones(self.zones.centers, SIZE, ZoneShape(kind="circle"))
        # 左鍵中心往右 0.3·D：圓形（半徑 0.25·D）外，三段長方形的左鍵內。
        tips = [(753 + 0.3 * 295, 249 + 0.3 * 105), (511 + 0.3 * 321, 300 + 0.3 * 104)]
        self.assertEqual(circle.classify(tips), "outside")
        self.assertEqual(self.zones.classify(tips), "outside")  # 預設空白帶 0.25～0.75
        self.assertEqual(Zones(self.zones.centers, SIZE, ZoneShape(gap=0.3)).classify(tips), "left")

    def _at(self, along, across=0.0):
        tips = []
        for eye in (0, 1):
            c0, u = self.zones.centers[eye, 0], self.zones.axis[eye]
            tips.append(tuple(c0 + along * u + across * np.array([-u[1], u[0]])))
        return tips

    def test_band_default_reaches_frame_edges(self):
        for along, across, expected in (
            (-2.0, 0.0, "left"), (0.2, 1.5, "left"), (0.5, 0.0, "outside"), (0.74, 0.0, "outside"),
            (0.8, -1.5, "right"), (2.5, 0.0, "right"),
        ):
            self.assertEqual(self.zones.classify(self._at(along, across)), expected, (along, across))

    def test_band_limited_regions(self):
        limited = Zones(self.zones.centers, SIZE, ZoneShape(gap=0.3, outer=0.5, half_height=0.5))
        def at(along, across=0.0):
            # 每眼以兩鍵中心連線為軸，along 沿連線、across 垂直連線（單位：兩鍵中心距離）。
            tips = []
            for eye in (0, 1):
                c0, u = self.zones.centers[eye, 0], self.zones.axis[eye]
                tips.append(tuple(c0 + along * u + across * np.array([-u[1], u[0]])))
            return tips
        for along, across, expected in (
            (-0.45, 0.0, "left"), (0.30, 0.45, "left"), (0.5, 0.0, "outside"),   # 中間空白帶
            (0.70, -0.45, "right"), (1.45, 0.0, "right"),
            (-0.6, 0.0, "outside"), (1.6, 0.0, "outside"), (0.0, 0.6, "outside"),
        ):
            self.assertEqual(limited.classify(at(along, across)), expected, (along, across))

    def test_band_eyes_must_agree(self):
        left_eye_left = (753, 249)
        right_eye_right = (832, 404)
        self.assertEqual(self.zones.classify([left_eye_left, right_eye_right]), "outside")

    def test_taught_gap_center_moves_middle_band(self):
        moved = Zones(self.zones.centers, SIZE, ZoneShape(), gap_center=[0.7, 0.7])
        tips = self._at(0.9)
        self.assertEqual(self.zones.classify(tips), "right")  # 預設中間帶 0.25～0.75，0.9 屬右鍵
        self.assertEqual(moved.classify(tips), "outside")     # 中間線教在 0.7 後，0.9 是空白帶
        with self.assertRaises(ValueError):                   # 空白帶不能蓋到按鈕中心
            Zones(self.zones.centers, SIZE, ZoneShape(gap=0.5), gap_center=[0.2, 0.5])

    def test_band_outlines_match_classification(self):
        for eye in (0, 1):
            for name, corners in zip(("left", "right"), self.zones.outlines(eye)):
                inner = corners.mean(axis=0)
                self.assertEqual(self.zones._eye_zone(eye, inner), name)

    def test_zone_shape_validation(self):
        for bad in (dict(kind="square"), dict(kind="circle", radius=0.5), dict(gap=1.0),
                    dict(gap=float("inf")), dict(half_height=0.0), dict(outer=-0.1),
                    dict(outer=float("nan"))):
            with self.assertRaises(ValueError):
                ZoneShape(**bad)

    def test_teach_rejects_scattered_samples(self):
        left = [((753, 249), (511, 300))] * 3
        right = [((1048, 354), (832, 404))] * 2 + [((900, 300), (670, 352))]
        with self.assertRaises(ValueError):
            Zones.teach([left, right], SIZE)


class TableDisparityTests(unittest.TestCase):
    def test_plane_fit_and_height(self):
        a, b, c = 0.03, -0.4, 320.0
        points = [(x, y, a * x + b * y + c) for x, y in ((650, 110), (1090, 330), (680, 430), (950, 540), (840, 610))]
        self.assertTrue(all(abs(u - v) < 1e-6 for u, v in zip(fit_plane(points), (a, b, c))))
        plane = TableDisparity((a, b, c), ["L", "R"], list(SIZE), -50.0, [])
        on_table = StereoTip((700, 300), (700 - (a * 700 + b * 300 + c), 350))
        self.assertAlmostEqual(plane.height_px(on_table), 0.0)
        lifted = StereoTip((700, 300), (on_table.right[0] - 60, 350))
        self.assertAlmostEqual(plane.height_px(lifted), 60.0)
        self.assertTrue(plane.vertical_offset_ok(on_table, 25))
        self.assertFalse(plane.vertical_offset_ok(StereoTip((700, 300), (500, 245)), 25))

    def test_collinear_points_rejected(self):
        with self.assertRaises(ValueError):
            fit_plane([(0, 0, 1), (1, 1, 2), (2, 2, 3)])

    def test_fit_reports_and_reload_checks_camera(self):
        with TemporaryDirectory() as tmp:
            paths = []
            for i, (x, y) in enumerate(((650, 110), (1090, 330), (680, 430), (950, 540))):
                d = 0.03 * x - 0.4 * y + 320
                samples = [{"left": {"tip_px": [x, y]}, "right": {"tip_px": [x - d, y + 50]}}] * 6
                path = Path(tmp, f"{i}.json")
                path.write_text(json.dumps({"samples": samples}))
                paths.append(path)
            plane, diagnostics = fit_reports(paths, ["L", "R"], SIZE)
            self.assertTrue(all(abs(row["leave_one_out_px"]) < 1e-6 for row in diagnostics))
            out = Path(tmp, "table.json")
            out.write_text(json.dumps(plane.to_json()))
            self.assertEqual(TableDisparity.load(out, ["L", "R"], SIZE).vertical_offset_median, -50)
            with self.assertRaises(ValueError):
                TableDisparity.load(out, ["R", "L"], SIZE)


class StateMachineTests(unittest.TestCase):
    def setUp(self):
        self.machine = TouchStateMachine(TouchConfig())
        self.t = 0.0

    def run_frames(self, zone, height, duration_ms, frame_ms=50):
        events, end = [], self.t + duration_ms
        while self.t < end:
            step = self.machine.update(self.t, zone, height)
            if step.event:
                events.append((step.event, step.zone, step.press_id))
            self.t += frame_ms
        return events

    def arm(self):
        self.run_frames("outside", HOVER3, 200)
        self.assertEqual(self.machine.state, "hover")

    def test_start_requires_release(self):
        self.assertEqual(self.run_frames("left", TOUCH, 500), [])
        self.assertEqual(self.machine.state, "need_release")

    def test_tap_left_once(self):
        self.arm()
        self.assertEqual(self.run_frames("left", TOUCH, 150), [("touch_down", "left", 1)])
        self.assertEqual(self.run_frames("left", TOUCH, 2000), [])  # 長按不重送
        self.assertEqual(self.run_frames("left", HOVER3, 200), [("touch_up", "left", 1)])

    def test_hover_does_not_press(self):
        self.arm()
        self.assertEqual(self.run_frames("left", HOVER3, 1000), [])
        self.assertEqual(self.run_frames("right", HOVER1, 1000), [])

    def test_single_frame_dip_does_not_press(self):
        self.arm()
        self.run_frames("right", HOVER1, 200)
        self.assertEqual(self.run_frames("right", 10.0, 50), [])  # 1 cm 懸空的單幀最低值
        self.assertEqual(self.run_frames("right", HOVER1, 200), [])

    def test_gap_touch_then_slide_does_not_trigger(self):
        self.arm()
        self.assertEqual(self.run_frames("outside", TOUCH, 300), [])
        self.assertEqual(self.machine.state, "blocked")
        self.assertEqual(self.run_frames("left", TOUCH, 500), [])  # 貼桌滑入左鍵
        self.run_frames("left", HOVER3, 200)
        self.assertEqual(self.run_frames("left", TOUCH, 150), [("touch_down", "left", 1)])

    def test_switch_zone_during_candidate_blocks(self):
        self.arm()
        self.machine.update(self.t, "left", TOUCH)
        self.t += 30
        self.assertEqual(self.run_frames("right", TOUCH, 500), [])
        self.assertEqual(self.machine.state, "blocked")

    def test_slide_while_pressed_keeps_locked_zone(self):
        self.arm()
        self.run_frames("left", TOUCH, 150)
        self.assertEqual(self.run_frames("right", TOUCH, 500), [])
        self.assertEqual(self.run_frames("right", HOVER3, 200), [("touch_up", "left", 1)])

    def test_brief_loss_keeps_press(self):
        self.arm()
        self.run_frames("left", TOUCH, 150)
        self.assertEqual(self.run_frames("lost", None, 150), [])
        self.assertEqual(self.machine.state, "pressed")

    def test_long_loss_cancels_and_requires_release(self):
        self.arm()
        self.run_frames("left", TOUCH, 150)
        self.assertEqual(self.run_frames("lost", None, 300), [("tracking_lost", None, 1)])
        self.assertEqual(self.run_frames("left", TOUCH, 500), [])   # 恢復時仍貼桌：不補發
        self.run_frames("left", HOVER3, 200)
        self.assertEqual(self.run_frames("right", TOUCH, 150), [("touch_down", "right", 2)])

    def test_implausible_below_table_is_invalid(self):
        self.arm()
        self.run_frames("left", TOUCH, 150)
        self.assertEqual(self.run_frames("left", -48.0, 300), [("tracking_lost", None, 1)])

    def test_invalid_frame_resets_candidate(self):
        self.arm()
        self.run_frames("left", TOUCH, 50)
        self.run_frames("lost", None, 50)
        self.assertEqual(self.machine.state, "hover")
        self.assertEqual(self.run_frames("left", TOUCH, 50), [])
        self.assertEqual(self.run_frames("left", TOUCH, 100), [("touch_down", "left", 1)])

    def test_config_rejects_inverted_thresholds(self):
        with self.assertRaises(ValueError):
            TouchConfig(enter_px=30, exit_px=15)


if __name__ == "__main__":
    unittest.main()

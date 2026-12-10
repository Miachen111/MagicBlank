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

    def _at(self, frac, dy=0.0):
        """每眼：x 在左鍵中心往右 frac 個兩鍵水平距離、y 在兩鍵連線上再往下 dy 像素。"""
        tips = []
        for eye in (0, 1):
            c0, u = self.zones.centers[eye, 0], self.zones.axis[eye]
            tips.append(tuple(c0 + frac * u + np.array([0.0, dy])))
        return tips

    def test_band_default_reaches_frame_edges(self):
        for frac, dy, expected in (
            (-2.0, 0.0, "left"), (0.2, 400, "left"), (0.5, 0.0, "outside"), (0.74, -300, "outside"),
            (0.8, -400, "right"), (2.5, 0.0, "right"),
        ):
            self.assertEqual(self.zones.classify(self._at(frac, dy)), expected, (frac, dy))

    def test_band_limited_regions(self):
        limited = Zones(self.zones.centers, SIZE, ZoneShape(gap=0.3, outer=0.5, half_height=0.5))
        for frac, dy, expected in (
            (-0.45, 0.0, "left"), (0.30, 100, "left"), (0.5, 0.0, "outside"),
            (0.70, -100, "right"), (1.45, 0.0, "right"),
            (-0.6, 0.0, "outside"), (1.6, 0.0, "outside"), (0.0, 200, "outside"),
        ):
            self.assertEqual(limited.classify(self._at(frac, dy)), expected, (frac, dy))

    def test_default_middle_line_is_vertical(self):
        # 兩鍵中間（x 比例 0.4）但在畫面上比連線低很多的碰桌，仍在空白帶，不會被斜邊劃到右鍵。
        self.assertEqual(self.zones.classify(self._at(0.4, 350)), "outside")
        for eye in (0, 1):
            for corners in self.zones.outlines(eye):
                self.assertAlmostEqual(corners[0][0], corners[3][0])
                self.assertAlmostEqual(corners[1][0], corners[2][0])

    def test_band_eyes_must_agree(self):
        left_eye_left = (753, 249)
        right_eye_right = (832, 404)
        self.assertEqual(self.zones.classify([left_eye_left, right_eye_right]), "outside")

    def test_taught_slanted_middle_line(self):
        # 中間線在畫面上往右下斜：上端 x 比例 0.3、下端 0.7（每眼各自以兩點表示）。
        line = []
        for eye in (0, 1):
            c0, u = self.zones.centers[eye, 0], self.zones.axis[eye]
            top, bottom = c0 + 0.3 * u + (0, -300), c0 + 0.7 * u + (0, 300)
            line.append([top.tolist(), bottom.tolist()])
        slanted = Zones(self.zones.centers, SIZE, ZoneShape(gap=0.3), line)
        # 上方 x 比例 0.55：垂直中間線算空白帶，斜線下它已在線的右側很遠 → 右鍵。
        self.assertEqual(Zones(self.zones.centers, SIZE, ZoneShape(gap=0.3)).classify(self._at(0.55, -300)), "outside")
        self.assertEqual(slanted.classify(self._at(0.55, -300)), "right")
        # 下方 x 比例 0.4：垂直中間線算空白帶；斜線下它在線的左側 → 左鍵。
        self.assertEqual(slanted.classify(self._at(0.4, 300)), "left")
        with self.assertRaises(ValueError):  # 中間線不能是水平線
            Zones(self.zones.centers, SIZE, ZoneShape(), [[[700, 300], [900, 300]]] * 2)
        with self.assertRaises(ValueError):  # 空白帶不能蓋到按鈕中心
            Zones(self.zones.centers, SIZE, ZoneShape(gap=0.5), [[[780, 0], [780, 1]], [[560, 0], [560, 1]]])

    def test_fit_gap_line(self):
        from vision.button_preview import fit_gap_line
        one = fit_gap_line([[(900, 300)], [(670, 350)]])
        self.assertEqual(one[0][0][0], one[0][1][0])  # 一點 → 垂直線
        two = fit_gap_line([[(880, 200), (940, 500)], [(650, 250), (700, 550)]])
        self.assertAlmostEqual(two[0][0][0], 880)
        self.assertAlmostEqual(two[0][1][0], 940)
        with self.assertRaises(ValueError):
            fit_gap_line([[(880, 300), (940, 305)], [(650, 350), (700, 352)]])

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

    def test_two_frames_at_12_fps_press(self):
        # 實測約 82 ms 一幀；press_ms 50 時連續兩幀貼桌即確認（100 ms 時要三幀）。
        self.arm()
        self.assertEqual(self.run_frames("left", TOUCH, 2 * 82, frame_ms=82), [("touch_down", "left", 1)])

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

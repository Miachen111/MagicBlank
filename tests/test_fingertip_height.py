"""已知幾何的合成量測；不需要 Pi 相機或 MediaPipe。"""

from contextlib import nullcontext, redirect_stdout
from dataclasses import replace
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2
import numpy as np

from vision.fingertip_height import HeightEstimator, TablePlane, main
from vision.stereo_pairing import EyeFrame, FramePair


class TipTracker:
    def __init__(self, xy):
        self.xy = xy

    def track(self, image):
        return SimpleNamespace(image_xy_normalized=self.xy)


class HeightTests(unittest.TestCase):
    def setUp(self):
        self.size = (640, 480)
        k = np.array([[400., 0, 320], [0, 400., 240], [0, 0, 1.]])
        self.baseline = 56.
        self.matrices = {}
        geometry = {"main": {"size": list(self.size)}, "scaler_crop": [0, 0, *self.size]}
        metadata = {"geometry": {}, "left_right_order": ["left", "right"],
                    "image_size": list(self.size), "capture": {"max_age_ms": 500.}}
        eyes = []
        for index, side in enumerate(("left", "right"), start=1):
            p = np.column_stack((k, np.zeros(3)))
            if side == "right":
                p[0, 3] = -k[0, 0] * self.baseline
            rotation, _ = cv2.Rodrigues(np.array([0.02 * index, -0.03 * index, 0.01]))
            self.matrices.update({
                f"K{index}": k, f"D{index}": np.array([0.08, -0.02, 0.001, 0.002, 0.]),
                f"R{index}": rotation, f"P{index}": p,
            })
            metadata["geometry"][side] = geometry
            metadata[f"{side}_camera_id"] = side
            metadata[f"valid_roi_{side}"] = [0, 0, *self.size]
            eyes.append(EyeFrame(np.empty((0, 0, 3)), side, 0, 0, None, time.monotonic_ns(), "test",
                                 self.size, "RGB888", {"geometry": geometry}))
        self.pair = FramePair(*eyes, 0, 0, 0., 1, True, None)
        self.plane = TablePlane(np.array([0., 0.6, -0.8]), 480.)
        self.estimator = HeightEstimator(metadata, self.matrices, self.plane, 2., 2.)

    def trackers(self, xyz):
        trackers = []
        for index in (1, 2):
            center = np.array([(index - 1) * self.baseline, 0., 0.])
            raw = self.matrices[f"R{index}"].T @ (xyz - center)
            pixels, _ = cv2.projectPoints(
                raw.reshape(1, 3), np.zeros(3), np.zeros(3),
                self.matrices[f"K{index}"], self.matrices[f"D{index}"],
            )
            trackers.append(TipTracker(pixels.reshape(2) / self.size))
        return trackers

    def test_signed_distance_to_tilted_plane(self):
        for height in (0., 5., 10., -3.):
            with self.subTest(height=height):
                xyz = np.array([30., 0., 600.]) + self.plane.normal * height
                result = self.estimator.measure(self.pair, *self.trackers(xyz))
                self.assertEqual(result.status, "ok")
                np.testing.assert_allclose(result.xyz_mm, xyz, atol=1e-5)
                self.assertAlmostEqual(result.height_mm, height, places=5)

    def test_lost_eye_or_pair_clears_both_fields_and_recovers(self):
        left, right = self.trackers([0., 0., 600.])
        self.assertEqual(self.estimator.measure(self.pair, left, right).status, "ok")
        for pair, ltip, rtip in (
            (self.pair, TipTracker(None), right), (self.pair, left, TipTracker(None)),
            (replace(self.pair, valid=False, left=None, discard_reason="delta_exceeded"), left, right),
            (replace(self.pair, right=replace(self.pair.right, metadata={})), left, right),
            (replace(self.pair, left=replace(self.pair.left, camera_id="right")), left, right),
        ):
            result = self.estimator.measure(pair, ltip, rtip)
            self.assertEqual(result.status, "invalid")
            self.assertIsNone(result.height_mm)
            self.assertIsNone(result.xyz_mm)
        result = self.estimator.measure(self.pair, *self.trackers([0., 10., 600.]))
        self.assertAlmostEqual(result.height_mm, 6.)

    def test_unreliable_correspondences(self):
        left, right = self.trackers([0., 0., 600.])
        for dx, dy, reason in ((0., 0.04, "縱座標差"), (0.057, 0., "視差過小"),
                               (0.09, 0., "鏡頭後方")):
            with self.subTest(reason=reason):
                moved = TipTracker(right.xy + [dx, dy])
                result = self.estimator.measure(self.pair, left, moved)
                self.assertIn(reason, result.reason)
                self.assertIsNone(result.height_mm)
        self.estimator.metadata["valid_roi_right"] = [0, 0, 4, 4]
        result = self.estimator.measure(self.pair, left, right)
        self.assertIn("有效區外", result.reason)
        self.assertIsNone(result.height_mm)

    def test_result_expires_during_inference(self):
        tips = self.trackers([0., 0., 600.])
        after_inference = self.pair.left.host_received_monotonic_ns + 501_000_000
        with patch("vision.fingertip_height.time.monotonic_ns", return_value=after_inference):
            result = self.estimator.measure(self.pair, *tips)
        self.assertIn("過期", result.reason)
        self.assertIsNone(result.height_mm)

    def test_load_plane_checks_calibration_frame_and_orientation(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "table-plane.json"
            data = dict(schema_version=1, calibration_id="synthetic", frame="rectified_left",
                        normal=[0, 6, -8], offset_mm=4800)
            path.write_text(json.dumps(data))
            plane = TablePlane.load(path, "synthetic")
            np.testing.assert_allclose(plane.normal, self.plane.normal)
            self.assertEqual(plane.offset_mm, self.plane.offset_mm)
            for change in ({"calibration_id": "old"}, {"frame": "raw_left"},
                           {"normal": [0, 0, 0]}, {"offset_mm": -4800}):
                path.write_text(json.dumps(data | change))
                with self.assertRaises(ValueError):
                    TablePlane.load(path, "synthetic")

    def test_cli_without_calibration(self):
        with TemporaryDirectory() as directory, redirect_stdout(io.StringIO()) as output:
            missing = str(Path(directory) / "absent")
            with patch("sys.argv", ["height", "--calibration", missing, "--plane", missing]):
                self.assertEqual(main(), 2)
            record = json.loads(output.getvalue())
            self.assertEqual(record["status"], "uncalibrated")
            self.assertIsNone(record["height_mm"])

    def test_cli_reads_artifacts_and_streams_valid_then_invalid(self):
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            calibration, plane = folder / "stereo.npz", folder / "plane.json"
            meta = self.estimator.metadata | {
                "calibration_id": "synthetic", "schema_version": 1, "translation_unit": "mm",
                "capture": {"requested_fps": 30., "max_pair_delta_ms": 10.},
            }
            np.savez(calibration, metadata_json=json.dumps(meta), **self.matrices,
                     R=np.eye(3), T=np.array([[-self.baseline], [0], [0]]), Q=np.eye(4))
            plane.write_text(json.dumps(dict(schema_version=1, calibration_id="synthetic",
                                             frame="rectified_left", normal=[0, 6, -8], offset_mm=4800)))
            left, right = self.trackers([0., 10., 600.])
            tracker_factory = Mock(side_effect=[nullcontext(left), nullcontext(right)])
            camera = Mock()
            camera.read_pair.side_effect = [
                self.pair, replace(self.pair, valid=False, discard_reason="delta_exceeded"),
                RuntimeError("擷取中斷"),
            ]
            with (
                patch("sys.argv", ["height", "--calibration", str(calibration), "--plane", str(plane)]),
                patch.dict("sys.modules", {"vision.hand_tracker": SimpleNamespace(HandTracker=tracker_factory)}),
                patch("vision.fingertip_height.StereoCamera", return_value=nullcontext(camera)),
                redirect_stdout(io.StringIO()) as output,
            ):
                self.assertEqual(main(), 1)
            first, discarded, stopped = map(json.loads, output.getvalue().splitlines())
            self.assertAlmostEqual(first["height_mm"], 6.)
            for row in (discarded, stopped):
                self.assertEqual(row["status"], "invalid")
                self.assertIsNone(row["height_mm"])
                self.assertIsNone(row["xyz_mm"])

"""MagicBlank single-camera pinch test. Place next to hand_landmarker.task."""
import argparse
from contextlib import contextmanager
from math import dist, isfinite
from pathlib import Path
from time import monotonic_ns

CLOSE_RATIO = 0.25
OPEN_RATIO = 0.40
DWELL_MS = 100


class PinchDetector:
    """Require an open hand after tracking starts or is lost."""

    def __init__(self):
        self.state = "WAIT_OPEN"
        self.since = None
        self.tracked = False

    def update(self, ratio, now):
        if ratio is None:
            event = "tracking_lost" if self.tracked else None
            self.tracked = False
            self.state = "WAIT_OPEN"
            self.since = None
            return event

        self.tracked = True
        if self.state == "READY":
            crossing = ratio < CLOSE_RATIO
            next_state, event = "PRESSED", "touch_down"
        else:
            crossing = ratio > OPEN_RATIO
            next_state = "READY"
            event = "touch_up" if self.state == "PRESSED" else None

        if not crossing:
            self.since = None
            return None
        if self.since is None:
            self.since = now
        if now - self.since < DWELL_MS:
            return None
        self.since = None
        self.state = next_state
        return event


@contextmanager
def camera_frames(pi_index):
    if pi_index is not None:
        from vision.camera import Picamera2Source

        with Picamera2Source(camera_index=pi_index) as source:
            yield lambda: source.read().image_bgr
        return

    import cv2

    camera = cv2.VideoCapture(0)
    try:
        if not camera.isOpened():
            raise RuntimeError("Cannot open webcam 0. Close other camera apps.")

        def read_webcam():
            ok, frame = camera.read()
            if not ok:
                raise RuntimeError("Cannot read the webcam.")
            return frame

        yield read_webcam
    finally:
        camera.release()


def main():
    parser = argparse.ArgumentParser(description="單手捏合測試")
    parser.add_argument("--pi", type=int, metavar="INDEX", help="使用指定的 Pi CSI 相機")
    parser.add_argument("--model", type=Path, default=Path(__file__).with_name("hand_landmarker.task"))
    parser.add_argument("--no-window", action="store_true", help="終端機模式，按 Ctrl+C 結束")
    args = parser.parse_args()
    import cv2
    import mediapipe as mp

    model = args.model
    if not model.is_file():
        raise SystemExit(f"找不到模型：{model}")
    vision = mp.tasks.vision
    options = vision.HandLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(model)),
        running_mode=vision.RunningMode.VIDEO,
        num_hands=1,
    )
    detector = PinchDetector()
    last_ms = -1
    last_label = None
    try:
        with vision.HandLandmarker.create_from_options(options) as landmarker, camera_frames(args.pi) as read_frame:
            while True:
                frame = read_frame()
                now = max(last_ms + 1, monotonic_ns() // 1_000_000)
                last_ms = now
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                result = landmarker.detect_for_video(image, now)
                ratio = None
                if result.hand_landmarks:
                    hand = result.hand_landmarks[0]
                    height, width = frame.shape[:2]
                    points = [(p.x * width, p.y * height) for p in hand]
                    palm_width = dist(points[5], points[17])
                    valid_points = all(
                        isfinite(points[i][0]) and 0 <= points[i][0] < width
                        and isfinite(points[i][1]) and 0 <= points[i][1] < height
                        for i in (4, 5, 8, 17)
                    )
                    if valid_points and palm_width >= 1:
                        ratio = dist(points[4], points[8]) / palm_width
                    for i, color in [(4, (0, 165, 255)), (8, (0, 255, 0))]:
                        x, y = points[i]
                        if args.no_window or not valid_points:
                            continue
                        cv2.circle(frame, (round(x), round(y)), 7, color, -1)
                event = detector.update(ratio, now)
                if event:
                    print(f"mode=pinch  {event}", flush=True)
                if args.no_window:
                    state = "LOST" if ratio is None else detector.state
                    if state != last_label:
                        print(f"state={state}", flush=True)
                        last_label = state
                    continue
                label = "LOST" if ratio is None else f"{detector.state}  ratio={ratio:.2f}"
                cv2.putText(frame, "PINCH  " + label, (12, 32),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 255, 255), 2)
                cv2.imshow("MagicBlank - Pinch (q to quit)", frame)
                if cv2.waitKey(1) & 0xFF == ord("q"):
                    break
    except KeyboardInterrupt:
        pass
    finally:
        if not args.no_window:
            cv2.destroyAllWindows()


if __name__ == "__main__":
    main()

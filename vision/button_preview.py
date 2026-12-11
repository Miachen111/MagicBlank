"""單指雙目雙按鈕：雙眼選區判斷 left／right，桌面視差平面判斷是否碰桌。

畫面同時顯示單眼位置與雙目視差，用來說明碰桌判斷來自雙目深度而非單眼 2D 位置。
預設只輸出終端機（JSON 行）；加 --mqtt 時握手後送出觸控事件 v2，不直接控制設備。
"""

import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json
import math
import os
from pathlib import Path
import time
import uuid

import cv2
import numpy as np

from .camera import StereoCamera
from .table_disparity import DEFAULT_PATH as TABLE_PATH, StereoTip, TableDisparity, report_tips
from .touch_logic import BUTTONS, TouchConfig, TouchStateMachine, Zones, ZoneShape

SIZE = (1640, 1232)  # 與 check_arm_view 採樣設定相同
DEFAULT_LAYOUT = Path("data/vision-buttons.json")
VIEW_W, VIEW_H = 574, 431
GRAPH_H = 240
HISTORY = 150
STATE_COLORS = {
    "need_release": (0, 160, 255), "hover": (200, 200, 200), "candidate": (0, 220, 255),
    "pressed": (60, 220, 60), "blocked": (60, 60, 230),
}


def load_layout(path: Path, camera_ids, shape: ZoneShape = ZoneShape()) -> Zones:
    layout = json.loads(path.read_text(encoding="utf-8"))
    if layout["camera_ids"] != camera_ids or layout["size"] != list(SIZE):
        raise ValueError("按鈕設定與目前相機或解析度不符，請重新採樣")
    return Zones(layout["centers"], SIZE, shape, layout.get("gap_line"))


def zone_shape_from_args(args) -> ZoneShape:
    return ZoneShape(kind=args.zone_shape, gap=args.zone_gap, outer=args.zone_outer,
                     half_height=args.zone_half_height)


def add_zone_arguments(parser):
    parser.add_argument("--zone-shape", choices=("band", "circle"), default="band",
                        help="band：以中間線分成左鍵｜空白帶｜右鍵（預設）；circle：原本的圓形按鈕")
    defaults = ZoneShape()
    parser.add_argument("--zone-gap", type=float, default=defaults.gap,
                        help="中間空白帶寬，單位為兩鍵中心的水平距離")
    parser.add_argument("--zone-outer", type=float, default=defaults.outer,
                        help="每鍵往外延伸到中心外多遠（同單位；預設 inf＝到畫面邊界）")
    parser.add_argument("--zone-half-height", type=float, default=defaults.half_height,
                        help="離兩鍵中心連線上下各多遠，單位為兩鍵中心距離（預設 inf＝到畫面邊界）")


def fit_gap_line(points_by_eye):
    """每眼的中間線點（原圖像素）→ 每眼兩點表示的直線。一點為垂直線，兩點以上以 x = a·y + b 最小平方擬合。"""
    lines = []
    for points in points_by_eye:
        pts = np.asarray(points, dtype=float)
        if len(pts) == 1:
            x, y = pts[0]
            lines.append([[x, y], [x, y + 1.0]])
            continue
        ys = pts[:, 1]
        if ys.max() - ys.min() < 20:
            raise ValueError("中間線兩端在畫面上的上下距離太近（< 20 px），請在中間線的前、後兩端各碰一次")
        a, b = np.polyfit(ys, pts[:, 0], 1)
        lines.append([[a * ys.min() + b, ys.min()], [a * ys.max() + b, ys.max()]])
    return lines


def teach_gap(report_paths, layout_path: Path, camera_ids, shape: ZoneShape = ZoneShape()):
    """以在實體中間線上碰桌的 check_arm_view 報告（建議前、後端各一份）設定中間線，寫回按鈕設定檔。"""
    points = [[], []]
    for path in report_paths:
        report = json.loads(path.read_text(encoding="utf-8"))
        if report.get("capture_error"):
            raise ValueError(f"{path} 擷取失敗：{report['capture_error']}")
        tips = report_tips(report)
        if len(tips) < 3:
            raise ValueError(f"{path} 雙眼指尖少於三對")
        for eye in (0, 1):
            points[eye].append(np.median([(t.left, t.right)[eye] for t in tips], axis=0))
    line = fit_gap_line(points)
    zones = load_layout(layout_path, camera_ids, ZoneShape(kind="circle"))
    band_shape = ZoneShape(kind="band", gap=shape.gap, outer=shape.outer, half_height=shape.half_height)
    Zones(zones.centers, SIZE, band_shape, line)  # 檢查中間線位於兩鍵之間、空白帶不蓋到按鈕中心
    layout = json.loads(layout_path.read_text(encoding="utf-8"))
    layout.pop("gap_center", None)
    layout["gap_line"], layout["gap_sources"] = line, [str(p) for p in report_paths]
    layout_path.write_text(json.dumps(layout, indent=2), encoding="utf-8")
    print(json.dumps(dict(layout=str(layout_path), gap_line=np.round(line, 1).tolist())))


def teach_layout(reports, out: Path, camera_ids, force: bool):
    samples = []
    for path in reports:
        report = json.loads(path.read_text(encoding="utf-8"))
        if report.get("capture_error"):
            raise ValueError(f"{path} 擷取失敗：{report['capture_error']}")
        samples.append([(t.left, t.right) for t in report_tips(report)])
    zones = Zones.teach(samples, SIZE)
    if out.exists() and not force:
        raise ValueError(f"{out} 已存在；確認取代時加 --force，或先自行改名備份")
    out.write_text(json.dumps(dict(
        camera_ids=camera_ids, size=list(SIZE), centers=zones.centers.tolist(),
        sources=[str(p) for p in reports],
    ), indent=2), encoding="utf-8")
    print(out)


def draw_graph(history, config: TouchConfig, width):
    """height_px（雙目）與左眼 y 變化（單眼）的時間曲線，同一像素刻度。"""
    graph = np.full((GRAPH_H, width, 3), 24, np.uint8)
    lo, hi = -40.0, 160.0
    to_y = lambda v: int(round((hi - min(max(v, lo), hi)) / (hi - lo) * (GRAPH_H - 1)))
    for value, color, label in ((config.enter_px, (60, 220, 60), "enter"),
                                (config.exit_px, (0, 160, 255), "exit"), (0, (90, 90, 90), "table")):
        y = to_y(value)
        cv2.line(graph, (0, y), (width, y), color, 1)
        cv2.putText(graph, f"{label} {value:g}", (width - 110, y - 4), cv2.FONT_HERSHEY_SIMPLEX, .42, color, 1)
    left_ys = [ly for _, ly in history if ly is not None]
    reference = float(np.median(left_ys)) if left_ys else 0.0
    step = width / HISTORY
    for index, key, color in ((0, "height", (255, 255, 255)), (1, "left_y", (60, 170, 255))):
        points = []
        for i, sample in enumerate(history):
            value = sample[index]
            if value is None:
                if len(points) > 1:
                    cv2.polylines(graph, [np.array(points, np.int32)], False, color, 2)
                points = []
                continue
            if index == 1:
                value -= reference  # 單眼只看相對變化
            points.append((int(i * step), to_y(value)))
        if len(points) > 1:
            cv2.polylines(graph, [np.array(points, np.int32)], False, color, 2)
    cv2.putText(graph, "white: stereo height above table (disparity px)", (10, 18),
                cv2.FONT_HERSHEY_SIMPLEX, .5, (255, 255, 255), 1)
    cv2.putText(graph, "orange: left-eye y only (px, minus median)", (10, 38),
                cv2.FONT_HERSHEY_SIMPLEX, .5, (60, 170, 255), 1)
    return graph


def render(pair, zones, tips, pointer_zone, step, info, history, config):
    frames = []
    for eye, frame in enumerate((pair.left, pair.right)):
        image = cv2.resize(frame.image_bgr, (VIEW_W, VIEW_H), interpolation=cv2.INTER_AREA)
        scale = VIEW_W / SIZE[0]
        outlines = zones.outlines(eye) if zones.shape.kind == "band" else None
        for i, center in enumerate(zones.centers[eye]):
            xy = tuple(np.rint(center * scale).astype(int))
            active = BUTTONS[i] == (step.zone or pointer_zone)
            color = (60, 220, 60) if active and step.state == "pressed" else (0, 220, 255) if active else (255, 195, 70)
            if outlines is None:
                cv2.circle(image, xy, round(zones.radius[eye] * scale), color, 2)
            else:
                cv2.polylines(image, [np.rint(outlines[i] * scale).astype(np.int32)], True, color, 2)
            cv2.putText(image, BUTTONS[i].upper(), xy, cv2.FONT_HERSHEY_SIMPLEX, .5, color, 2)
        if tips[eye] is not None:
            cv2.circle(image, tuple(np.rint(np.asarray(tips[eye]) * scale).astype(int)), 5, (0, 100, 255), -1)
            cv2.putText(image, f"({tips[eye][0]:.0f},{tips[eye][1]:.0f})", (10, VIEW_H - 12),
                        cv2.FONT_HERSHEY_SIMPLEX, .6, (255, 255, 255), 2)
        cv2.putText(image, ("LEFT" if eye == 0 else "RIGHT") + " EYE", (10, 22),
                    cv2.FONT_HERSHEY_SIMPLEX, .6, (255, 255, 255), 2)
        frames.append(image)
    view = np.hstack(frames)
    panel = np.full((70, view.shape[1], 3), 16, np.uint8)
    fmt = lambda v: "--" if v is None else f"{v:.1f}"
    cv2.putText(panel, f"disparity {fmt(info['disparity_px'])}  table {fmt(info['table_disparity_px'])}"
                f"  height {fmt(info['height_px'])} px  dy {fmt(info['vertical_offset_px'])}",
                (10, 26), cv2.FONT_HERSHEY_SIMPLEX, .65, (255, 255, 255), 2)
    label = f"{step.state.upper()}  zone={step.zone or pointer_zone}"
    if step.event:
        label += f"  >> {step.event}"
    cv2.putText(panel, label, (10, 58), cv2.FONT_HERSHEY_SIMPLEX, .75, STATE_COLORS[step.state], 2)
    return np.vstack([view, panel, draw_graph(history, config, view.shape[1])])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teach", nargs=2, type=Path, metavar=("LEFT_REPORT", "RIGHT_REPORT"),
                        help="以左、右鍵碰桌的 check_arm_view report.json 建立按鈕設定")
    parser.add_argument("--force", action="store_true", help="--teach 時覆寫既有設定")
    parser.add_argument("--teach-gap", type=Path, nargs="+", metavar="MIDDLE_REPORT",
                        help="在實體中間線上碰桌的 check_arm_view 報告（建議前、後端各一份）；以它們設定中間線")
    add_zone_arguments(parser)
    parser.add_argument("--layout", type=Path, default=DEFAULT_LAYOUT)
    parser.add_argument("--table", type=Path, default=TABLE_PATH, help="table_disparity 擬合結果")
    parser.add_argument("--mapping", type=Path, default=Path("data/stereo_mapping.json"))
    parser.add_argument("--model", type=Path, default=Path("models/hand_landmarker.task"))
    defaults = TouchConfig()
    parser.add_argument("--enter-px", type=float, default=defaults.enter_px)
    parser.add_argument("--exit-px", type=float, default=defaults.exit_px)
    parser.add_argument("--below-px", type=float, default=defaults.below_px)
    parser.add_argument("--press-ms", type=float, default=defaults.press_ms)
    parser.add_argument("--release-ms", type=float, default=defaults.release_ms)
    parser.add_argument("--lost-tolerance-ms", type=float, default=defaults.lost_tolerance_ms)
    parser.add_argument("--max-dy-deviation", type=float, default=25.0,
                        help="左右 y 差偏離擬合中位數超過此值（px）視為抓錯點")
    parser.add_argument("--max-age-ms", type=float, default=500.0)
    parser.add_argument("--no-window", action="store_true")
    parser.add_argument("--web", type=int, metavar="PORT",
                        help="在區網開唯讀網頁預覽（例如 8081），筆電瀏覽器開 http://<Pi 位址>:PORT/；不開本機視窗")
    parser.add_argument("--mqtt", action="store_true",
                        help="握手後把觸控事件 v2 送到 MQTT；連線設定讀 --env-file 與環境變數")
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    parser.add_argument("--hover-interval-ms", type=float, default=100.0)
    parser.add_argument("--web-host", default="0.0.0.0",
                        help="網頁預覽綁定位址；只給本機看時用 127.0.0.1")
    args = parser.parse_args()
    if args.web is not None:
        args.no_window = True

    if not (args.teach or args.teach_gap) and not args.no_window and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        raise ValueError("沒有可用的顯示器（DISPLAY 未設定，常見於 SSH）。"
                         "用筆電瀏覽器看請加 --web 8081；畫面要出現在 Pi 螢幕時先 export DISPLAY=:0；只看 JSON 時加 --no-window。")
    mapping = json.loads(args.mapping.read_text(encoding="utf-8"))
    ids = [mapping[s]["camera_id"] for s in BUTTONS]
    if args.teach:
        teach_layout(args.teach, args.layout, ids, args.force)
        return
    if args.teach_gap:
        teach_gap(args.teach_gap, args.layout, ids, zone_shape_from_args(args))
        return
    zones = load_layout(args.layout, ids, zone_shape_from_args(args))
    table = TableDisparity.load(args.table, ids, SIZE)
    config = TouchConfig(args.enter_px, args.exit_px, args.below_px, args.press_ms,
                         args.release_ms, args.lost_tolerance_ms)
    machine = TouchStateMachine(config)
    session_id, seq = str(uuid.uuid4()), 0
    history = deque(maxlen=HISTORY)
    print(json.dumps(dict(kind="config", session_id=session_id, touch=vars(config),
                          max_dy_deviation=args.max_dy_deviation, table=str(args.table),
                          layout=str(args.layout),
                          zone_shape={k: (str(v) if isinstance(v, float) and math.isinf(v) else v)
                                      for k, v in vars(zones.shape).items()},
                          gap_line=zones.gap_line.tolist())), flush=True)

    from .hand_tracker import HandTracker
    with ExitStack() as stack:
        trackers = [stack.enter_context(HandTracker(args.model)) for _ in BUTTONS]
        # 兩眼各自一個 MediaPipe 實例，可平行推論（Pi 5 實測 66 → 40 ms／對，結果相同）。
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=2))
        last_valid_ms = time.monotonic_ns() / 1e6
        cam = stack.enter_context(StereoCamera(args.mapping, *SIZE, fps=30, max_pair_delta_ms=10))
        if not args.no_window:
            stack.callback(cv2.destroyAllWindows)
        hub = None
        publisher = None
        if args.mqtt:
            from .mqtt_publisher import MqttSettings, connect, load_env_file
            settings = MqttSettings.from_env(load_env_file(args.env_file))
            publisher = connect(settings, SIZE, args.hover_interval_ms)
            stack.callback(publisher.client.loop_stop)
            stack.callback(publisher.client.disconnect)
            print(json.dumps(dict(kind="mqtt", status="connecting", host=settings.host, port=settings.port,
                                  username=settings.username)), flush=True)
        if args.web is not None:
            from .web_view import FrameHub, start
            hub = FrameHub()
            server = start(args.web_host, args.web, hub)
            stack.callback(server.shutdown)
            stack.callback(hub.close)
            print(json.dumps(dict(kind="web", url=f"http://<Pi 位址>:{args.web}/", host=args.web_host)), flush=True)
        while True:
            pair = cam.read_pair()
            tips = [None, None]
            invalid_reason = None
            t_ms = time.monotonic_ns() / 1e6
            if not pair.valid:
                # 配對器丟棄（時間差超限、佇列溢出）是相機端紀錄，不是手指觀測：
                # 不更新狀態機、不刷新畫面；只有長時間沒有任何有效配對才視為遺失。
                if t_ms - last_valid_ms <= args.lost_tolerance_ms:
                    continue
                invalid_reason = pair.discard_reason or "pair_invalid"
            else:
                last_valid_ms = t_ms
                eyes = (pair.left, pair.right)
                t_ms = min(e.host_received_monotonic_ns for e in eyes) / 1e6
                results = pool.map(lambda job: job[0].track(job[1].image_bgr).image_xy_normalized,
                                   zip(trackers, eyes))
                for i, xy in enumerate(results):
                    if xy is not None:  # 保留次像素，與報告的像素座標同一刻度
                        tips[i] = (xy[0] * SIZE[0], xy[1] * SIZE[1])
                if time.monotonic_ns() / 1e6 - t_ms > args.max_age_ms:
                    tips, invalid_reason = [None, None], "stale_frame"
            pointer_zone = zones.classify(tips)
            info = dict(disparity_px=None, table_disparity_px=None, height_px=None, vertical_offset_px=None)
            height = None
            if pointer_zone != "lost":
                tip = StereoTip(tips[0], tips[1])
                info.update(disparity_px=tip.disparity, table_disparity_px=table.table_disparity_at(tip.left),
                            height_px=table.height_px(tip), vertical_offset_px=tip.vertical_offset)
                if table.vertical_offset_ok(tip, args.max_dy_deviation):
                    height = info["height_px"]
                else:
                    invalid_reason = "vertical_offset_outlier"
            elif invalid_reason is None:
                invalid_reason = "fingertip_lost"
            step = machine.update(t_ms, pointer_zone, height)
            mqtt_sent = None
            if publisher is not None:
                publisher.tick()
                mqtt_sent = publisher.handle(step, tips[0], height)
            history.append((height, tips[0][1] if tips[0] else None))
            seq += 1
            print(json.dumps(dict(
                kind="vision_button", session_id=session_id, seq=seq, timestamp_ms=int(time.time() * 1000),
                source="vision", mode="surface_touch", event=step.event, state=step.state,
                zone=step.zone, pointer_zone=pointer_zone, press_id=step.press_id,
                distance_mm=None, height_unit="disparity_px", invalid_reason=invalid_reason,
                pair=pair.pair_id, left_tip=tips[0], right_tip=tips[1], **info,
                mqtt=None if publisher is None else publisher.status,
                mqtt_sent=None if mqtt_sent is None else mqtt_sent["event"],
            )), flush=True)
            if hub is not None or not args.no_window:
                if pair.valid:
                    view = render(pair, zones, tips, pointer_zone, step, info, history, config)
                else:
                    view = np.zeros((VIEW_H, VIEW_W * 2, 3), np.uint8)
                    cv2.putText(view, "No current stereo pair", (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 1, (255, 255, 255), 2)
                if hub is not None:
                    hub.publish(view, dict(
                        session_id=session_id, seq=seq, event=step.event, zone=step.zone,
                        pointer_zone=pointer_zone, press_id=step.press_id, state=step.state,
                        valid=step.valid, height_px=info["height_px"],
                        x=None if tips[0] is None else tips[0][0] / SIZE[0],
                        y=None if tips[0] is None else tips[0][1] / SIZE[1],
                        enter_px=config.enter_px, exit_px=config.exit_px,
                        mqtt=None if publisher is None else publisher.status))
                else:
                    cv2.imshow("MagicBlank vision buttons", view)
                    if cv2.waitKey(1) & 255 in (27, ord("q")):
                        break


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        raise SystemExit(str(exc))

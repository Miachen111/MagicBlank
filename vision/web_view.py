"""區網 MJPEG 預覽：只用標準函式庫，供筆電瀏覽器觀看 Pi 上的視覺畫面。

只讀不寫：沒有任何控制端點，不接收指令。僅在使用者明確加 --web 時啟動。
其他網頁可用 <img src="http://<pi>:<port>/stream.mjpg"> 嵌入同一畫面。
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from collections import deque
import json
from pathlib import Path
import threading
from urllib.parse import urlsplit

import cv2

DASHBOARD_DIR = Path(__file__).resolve().parents[1] / "dashboard"
# 只開放展示頁本身的檔案，不提供任意路徑存取。
STATIC = {
    "/demo": ("demo.html", "text/html; charset=utf-8"),
    "/demo.css": ("demo.css", "text/css; charset=utf-8"),
    "/demo.mjs": ("demo.mjs", "text/javascript; charset=utf-8"),
    "/demo-logic.mjs": ("demo-logic.mjs", "text/javascript; charset=utf-8"),
}

PAGE = """<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><title>MagicBlank 視覺預覽</title>
<style>
body{margin:0;background:#111;color:#eee;font-family:system-ui,sans-serif}
header{padding:8px 14px;display:flex;gap:18px;align-items:baseline}
#event{font-size:1.4em;font-weight:bold}
img{display:block;max-width:100%;margin:0 auto}
</style></head><body>
<header><span>MagicBlank 視覺預覽（雙目，未接 IoT）</span><a href="/demo" style="color:#6ee7cf">展示頁 →</a><span id="event">連線中…</span><span id="info"></span></header>
<img src="/stream.mjpg" alt="stereo view">
<p style="padding:4px 14px;color:#aaa;line-height:1.6">
NEED_RELEASE 請先抬手（啟動或遺失後）｜HOVER 懸空、可以按｜CANDIDATE 碰到了、確認中（0.05 秒）｜
PRESSED 已按下、鍵已鎖定｜BLOCKED 在按鈕外碰桌、抬手前都不觸發<br>
touch_down 按下（只送一次）｜touch_up 放開｜tracking_lost 追蹤遺失、取消這次按壓
</p>
<script>
const ev=document.getElementById('event'), info=document.getElementById('info');
async function poll(){
  try{
    const s=await (await fetch('/state.json',{cache:'no-store'})).json();
    ev.textContent=(s.last_event? s.last_event.event+' '+(s.last_event.zone??'') : '尚無按壓')+' ｜ 狀態 '+s.state;
    info.textContent='height_px '+(s.height_px==null?'--':s.height_px.toFixed(1));
  }catch(e){ev.textContent='與 Pi 斷線';}
  setTimeout(poll,200);
}
poll();
</script></body></html>"""


class FrameHub:
    """保存最新一張 JPEG 與狀態；串流端只取最新，不排隊舊畫面。"""

    def __init__(self, quality: int = 75):
        self.quality = quality
        self._condition = threading.Condition()
        self._jpeg: bytes | None = None
        self._version = 0
        self._state = {"state": "starting", "height_px": None, "last_event": None}
        self._frames = deque(maxlen=64)  # (序號, JSON)；給 /events 推送逐幀狀態
        self._frame_id = 0
        self.closed = False

    def publish(self, image, state: dict):
        ok, buffer = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, self.quality])
        with self._condition:
            if ok:
                self._jpeg, self._version = buffer.tobytes(), self._version + 1
            if state.get("event"):
                self._state["last_event"] = {"event": state["event"], "zone": state.get("zone")}
            self._state.update(state=state.get("state"), height_px=state.get("height_px"))
            self._frame_id += 1
            self._frames.append((self._frame_id, json.dumps(dict(state, id=self._frame_id), allow_nan=False)))
            self._condition.notify_all()

    def wait_states(self, after_id: int, timeout: float = 5.0):
        """回傳 after_id 之後的逐幀狀態；落後太多時從仍保留的最舊一筆開始。"""
        with self._condition:
            self._condition.wait_for(lambda: self.closed or self._frame_id > after_id, timeout)
            return [item for item in self._frames if item[0] > after_id]

    def wait_frame(self, after_version: int, timeout: float = 5.0):
        with self._condition:
            self._condition.wait_for(lambda: self.closed or self._version > after_version, timeout)
            return self._version, self._jpeg

    def state_json(self) -> bytes:
        with self._condition:
            return json.dumps(self._state).encode()

    def close(self):
        with self._condition:
            self.closed = True
            self._condition.notify_all()


def make_handler(hub: FrameHub):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):  # 不把每個請求印進 JSON 輸出
            pass

        def _send(self, body: bytes, content_type: str):
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = urlsplit(self.path).path  # 忽略 ?t= 之類的查詢字串（影像重連用）
            if path == "/":
                self._send(PAGE.encode(), "text/html; charset=utf-8")
            elif path == "/state.json":
                self._send(hub.state_json(), "application/json")
            elif path in STATIC:
                name, content_type = STATIC[path]
                try:
                    body = (DASHBOARD_DIR / name).read_bytes()
                except OSError:
                    self.send_error(404)
                    return
                self._send(body, content_type)
            elif path == "/events":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                last = 0
                try:
                    while not hub.closed:
                        items = hub.wait_states(last)
                        if not items:
                            self.wfile.write(b": keepalive\n\n")
                        for frame_id, payload in items:
                            self.wfile.write(f"id: {frame_id}\ndata: {payload}\n\n".encode())
                            last = frame_id
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass
            elif path == "/stream.mjpg":
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                version = 0
                try:
                    while not hub.closed:
                        version, jpeg = hub.wait_frame(version)
                        if jpeg is None:
                            continue
                        self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                         + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n")
                except (BrokenPipeError, ConnectionResetError):
                    pass
            else:
                self.send_error(404)

    return Handler


def start(host: str, port: int, hub: FrameHub) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((host, port), make_handler(hub))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server

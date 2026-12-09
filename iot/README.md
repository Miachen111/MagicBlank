# IoT 與 Node-RED｜B

<<<<<<< HEAD
目前有 `simulation.mjs`，供離線控制台練習模擬事件驗證、session／seq 去重、按壓生命週期與按鈕映射。只接受模擬來源，只有 LED 開／關白名單動作；沒有傳輸或 GPIO 功能。操作與測試方式見 [控制台說明](../dashboard/README.md)。

另有 [Windows 本機 MQTT／Node-RED 練習環境](local/README.md)，已驗證獨立 MQTT 收發、`flows.json` 的事件觀察，以及 `mapping.flows.json` 的本機模擬事件檢查、去重與按鈕映射。正式 session 握手、控制台與實際設備的整合仍待完成；未做硬體實測。
=======
## Pi 5 雙軸相機雲台

兩顆位置型 MG996R 由外部 4 × AA 電池盒供電（額定 6 V），與 Pi 共地。水平訊號接實體 33 腳（BCM 13），俯仰訊號接實體 12 腳（BCM 18）。程式辨識 RP1 GPIO 控制器後，透過 `lgpio.tx_servo` 輸出 50 Hz。此 Pi 的專案虛擬環境可載入系統套件 `python3-lgpio`。在其他 Pi OS 環境可用 `sudo apt install python3-lgpio`，用系統 Python 或可讀系統套件的虛擬環境執行。

從專案根目錄執行：

```bash
# 預演兩軸指令
.venv/bin/python -m iot.pan_tilt --pan 0 --tilt 0 --dry-run
# 實際輸出；單軸指令只驅動列出的那一軸
.venv/bin/python -m iot.pan_tilt --pan 0
# 兩軸定位，保留 30 秒供另一個終端機拍攝
.venv/bin/python -m iot.pan_tilt --pan 3 --tilt -2 --hold 30
```

0° 是設定的伺服中立點。初次發送脈波時，馬達可能從先前姿勢直接轉到指定位置，先確認相機排線與支架有活動空間。預設兩軸只開放 −10°～+10°，線性對應 1400～1600 µs。這是初次微調用的名義刻度，實際拍攝仰角取決於舵盤安裝和馬達行程。量過實際角度後，可複製 [pan_tilt.json](pan_tilt.json)，修改各軸兩個角度及對應脈寬，再用 `--config 路徑` 指定。軸向相反時可對調該軸的兩個脈寬值。

到時或按 Ctrl+C 會停止脈波。釋放後帶相機的俯仰軸可能下垂，實拍時應在保持期間拍攝。另一個終端機執行 `.venv/bin/python -m vision.check_arm_view --position center`，把食指停在預定按鈕，檢查雙眼辨識數與照片。軟體計時 PWM 可能產生抖動，應在 Pi 同時執行視覺程式時觀察相機是否晃動。定下角度並穩定固定，再建立桌面零平面。[lgpio 伺服 API](https://abyz.me.uk/lg/py_lgpio.html#tx_servo)

## Node-RED 與觸控事件

目前未實作。先用模擬事件或滑鼠輸入完成 LED 路徑，再整合真實觸控。
>>>>>>> origin/main

接收觸控、去重與有效性檢查 → 根據 shared/buttons.json 映射 → 發送設備命令 → 實際執行端回報狀態。只有 touch_down 觸發；不因 hover、重複封包、無效追蹤或重播事件重複操作。

Node-RED 流程匯出為 flows.json 再納入 Git，排除 flows_cred.json、密碼與私人設定。整合前先備份現有流程。

<<<<<<< HEAD
LED 可先實作明確的 on／off 指令，降低重送造成 toggle 反轉的問題。Servo 動作範圍、電源及位置／連續旋轉型須確認後才能實作。

本機 LED 命令／回報已整理為 [設備介面草案](../shared/PROTOCOL.md) 與 [人工範例](../shared/device-messages.draft.example.json)，正式三步 Session 握手整理為 [握手草案範例](../shared/session-handshake.draft.example.json)（B 已採用，待 A 確認對齊）。`local/mock-device.mjs`、`device.flows.json` 與 `dashboard.flows.json` 負責本機 `ghosttouch/test/*` 模擬串接與網頁 WebSocket 橋接；`v1.flows.json`、`local/v1-session.mjs`、`local/v1-device.mjs`（Pi 5 `desk-01` LED 含 `gpiod` 轉接層）、`local/v1-light-device.mjs`（Pi 4 `light-01` MG996R 骨架）與 `pi/` 跨機 Mosquitto 範本已備妥正式 `ghosttouch/v1/*` 雙機路徑。操作與交接步驟見 [本機練習說明](local/README.md) 與 [交接手冊](../docs/HANDOVER.md)。
=======
LED 可先實作明確的 on／off 指令，降低重送造成 toggle 反轉的問題。相機雲台由上方的本機命令控制，觸控事件中的第三顆設備按鈕仍停用。
>>>>>>> origin/main

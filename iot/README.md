# IoT 與 Node-RED｜B

本目錄包含兩部分：**觸控事件 v2 驗證、按鈕映射與 Node-RED／MQTT 執行端**（B 負責），以及 **Pi 5 雙軸相機雲台本機調整工具**（供相機對準桌面使用）。

---

## 一、觸控事件 v2 與 Node-RED 流程

整體處理順序：接收觸控（v2）→ 格式、session、`seq`、`press_id` 驗證與去重 → 依 `event.zone` 查詢 [shared/buttons.json](../shared/buttons.json) 白名單 → 送出設備命令或音樂動作 → 執行端回報狀態。不因 `hover`、重複封包、無效追蹤或重播事件重複觸發。

### 核心模組與流程檔案

| 檔案／目錄 | 用途 |
| --- | --- |
| [simulation.mjs](simulation.mjs) | 觸控事件 v2 與 `buttons.json` 驗證器、`press_id` 序列檢查，以及 `light_toggle`／`music_control` 長短按狀態機（無傳輸或 GPIO） |
| [local/README.md](local/README.md) | Windows 本機 MQTT／Node-RED 練習指南、快速啟動與自動驗收步驟 |
| [flows.json](flows.json)、[mapping.flows.json](mapping.flows.json)、[device.flows.json](device.flows.json) | 本機 `ghosttouch/test/*` 事件觀察、按鈕映射與模擬 LED（d1 草案）串接流程 |
| [dashboard.flows.json](dashboard.flows.json) | Node-RED 內建 WebSocket（`/ws/magicblank`）與 [網頁控制台](../dashboard/README.md) 雙向橋接流程 |
| [v1.flows.json](v1.flows.json)、[local/v1-session.mjs](local/v1-session.mjs) | 正式 `ghosttouch/v1/*` 三步 Session 握手（s1，`schema_version=1`）＋觸控事件 v2（`schema_version=2`）接收與雙機路由；預設拒絕 `simulated` |
| [local/v1-device.mjs](local/v1-device.mjs) | Pi 5（`desk-01`）LED 執行端（含軟體模擬與 `libgpiod` `gpioset` 轉接層） |
| [local/v1-light-device.mjs](local/v1-light-device.mjs)、[servo_press.py](servo_press.py) | Pi 4（`light-01`）MG996R 電燈開關執行端（`press_switch`；hardware driver 每次命令執行一次 `servo_press.py`，脈寬與供電確認由環境變數提供） |
| `pi/` | Pi 5 跨機 Mosquitto 設定與 ACL 範例（[mosquitto.pi.conf.example](pi/mosquitto.pi.conf.example)、[mosquitto.acl.example](pi/mosquitto.acl.example)） |

### 按鍵行為與協定介面

- **協定依據**：觸控事件 v2、按鈕白名單、設備介面草案 d1（[device-messages.draft.example.json](../shared/device-messages.draft.example.json)）與三步握手草案 s1（[session-handshake.draft.example.json](../shared/session-handshake.draft.example.json)）詳見 [shared/PROTOCOL.md](../shared/PROTOCOL.md)。
- **`light_toggle`（預設 `left`）**：每次 `touch_down` 送一次 `press_switch` 命令給 `light-01`（MG996R 壓下再回中立）；因教室電燈開關為按一下切換，IoT 層不保存燈狀態。
- **`music_control`（預設 `right`）**：按住達 `long_press_ms`（預設 `3000`，由設定決定）立刻切下一首；未滿即放開於 `touch_up` 切換播放／暫停；已切歌放開不再切換；`tracking_lost` 立即取消按壓與長按計時。
- **按下指示燈（任一鍵）**：按壓期間 `desk-01` LED 亮，`touch_up`／`tracking_lost` 時熄；與按鈕功能無關，只在亮滅改變時送 `led set` 命令。預設開啟，Node-RED 啟動前設 `GHOSTTOUCH_PRESS_LED=false` 可關閉。視覺程式整個中斷（不再送事件）時燈會停在最後狀態，直到下一次握手後的第一筆事件。
- **Node-RED 管理規範**：流程匯出為 `*.flows.json` 納入 Git，嚴禁提交 `flows_cred.json`、密碼或私人設定；整合匯入前先備份既有流程。

完整本機操作與跨機部署步驟見 [本機練習說明](local/README.md) 與 [交接與實機上線手冊](../docs/HANDOVER.md)。**2026-12-10 已在 Pi 4 實測：相機按左鍵 → Node-RED → light-01 → MG996R 按一下（見 [TESTING.md](../docs/TESTING.md)）。2026-12-11 已實測按下指示燈：相機按任一鍵 → desk-01 GPIO17 LED 亮、放開熄。**

---

## 二、Pi 5 雙軸相機雲台（本機調整工具）

相機雲台由本機命令控制，不在觸控事件按鈕白名單內。兩顆位置型 MG996R 由外部 4 × AA 電池盒供電（額定 6 V），與 Pi 共地。水平訊號接實體 33 腳（BCM 13），俯仰訊號接實體 12 腳（BCM 18）。程式辨識 RP1 GPIO 控制器後，透過 `lgpio.tx_servo` 輸出 50 Hz（[lgpio 伺服 API](https://abyz.me.uk/lg/py_lgpio.html#tx_servo)）。

此 Pi 的專案虛擬環境可載入系統套件 `python3-lgpio`；在其他 Pi OS 環境可用 `sudo apt install python3-lgpio`，以系統 Python 或可讀系統套件的虛擬環境執行。

從專案根目錄執行：

```bash
# 預演兩軸指令
.venv/bin/python -m iot.pan_tilt --pan 0 --tilt 0 --dry-run

# 實際輸出；單軸指令只驅動列出的那一軸
.venv/bin/python -m iot.pan_tilt --pan 0

# 兩軸定位，保留 30 秒供另一個終端機拍攝
.venv/bin/python -m iot.pan_tilt --pan 3 --tilt -2 --hold 30
```

- `0°` 是設定的伺服中立點。初次發送脈波時，馬達可能從先前姿勢直接轉到指定位置，操作前先確認相機排線與支架有活動空間。
- 預設兩軸僅開放 −10°～+10°，線性對應 1400～1600 µs（初次微調用的名義刻度，實際拍攝仰角取決於舵盤安裝與馬達行程）。量測實際角度後，可複製 [pan_tilt.json](pan_tilt.json) 修改各軸角度與脈寬並以 `--config <路徑>` 指定；軸向相反時可對調該軸兩個脈寬值。
- 到時或按 `Ctrl+C` 會停止脈波；釋放後帶相機的俯仰軸可能下垂，實拍時應在保持期間拍攝。可在另一個終端機執行 `.venv/bin/python -m vision.check_arm_view --position center` 檢查雙眼辨識數與照片，並觀察 Pi 同時跑視覺時軟體 PWM 是否造成晃動，定下角度並固定後再建立桌面零平面。

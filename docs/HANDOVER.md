# MagicBlank 交接與實機上線手冊

本文件整理目前 B（IoT／Node-RED／控制台）已完成的程式、Node-RED 流程與協定決策，供 **隊友 A（Vision）串接** 與 **拿到 Raspberry Pi 5／Pi 4 實機後接線部署** 直接使用。

> [!IMPORTANT]
> **實測狀態聲明**：Windows 本機練習與自動驗收為軟體模擬；Pi 5 ↔ Pi 4 跨機整合（視覺 s1 握手＋v2 觸控、Pi 5 GPIO17 LED、Pi 4 MG996R 與 Pi 4 `mpv` 音響）已於 2026-12-10～12-11 完成實機驗證，數據與限制見 [TESTING.md](TESTING.md)。

---

## 一、目前完成度總覽

| 模組／階段 | 狀態 | 關鍵檔案 |
| --- | --- | --- |
| 離線雙鍵網頁控制台（觸控 v2） | 已完成（可離線操作） | [dashboard/README.md](../dashboard/README.md) |
| 本機 MQTT／Node-RED 觀察與按鈕映射（v2） | 已完成（本機模擬驗證） | [iot/flows.json](../iot/flows.json)、[iot/mapping.flows.json](../iot/mapping.flows.json) |
| 設備命令／回報介面（d1）與模擬 LED | 草案維持 v1 格式，待 A／B 審查 | [shared/PROTOCOL.md](../shared/PROTOCOL.md)、[iot/device.flows.json](../iot/device.flows.json) |
| 網頁控制台 ↔ Node-RED WebSocket 雙向橋接 | 已完成（本機模擬驗證） | [iot/dashboard.flows.json](../iot/dashboard.flows.json)、[dashboard/bridge-state.mjs](../dashboard/bridge-state.mjs) |
| 正式 s1 三步握手 + v2 觸控接收與雙機路由 | 已與視覺端實機對接驗證（2026-12-10～12-11） | [iot/v1.flows.json](../iot/v1.flows.json)、[iot/local/v1-session.mjs](../iot/local/v1-session.mjs) |
| Pi 5 跨機 Mosquitto 帳密／ACL 範本 | 已於 Pi 5 套用驗證（5 帳號含 `music01`） | [iot/pi/mosquitto.pi.conf.example](../iot/pi/mosquitto.pi.conf.example)、[iot/pi/mosquitto.acl.example](../iot/pi/mosquitto.acl.example) |
| Pi 5（`desk-01`）LED `gpiod` 轉接層 | 已在 Pi 5 `gpiochip0`（GPIO17）實測通過（2026-12-11） | [iot/local/v1-executor.mjs](../iot/local/v1-executor.mjs)、[iot/local/v1-device.mjs](../iot/local/v1-device.mjs) |
| Pi 4（`light-01`）MG996R 執行端（`press_switch`） | 已在 Pi 4 實測：電池供電、相機按左鍵可驅動馬達（2026-12-10）；推力是否足以切換電燈開關未測 | [iot/local/v1-light-executor.mjs](../iot/local/v1-light-executor.mjs)、[iot/local/v1-light-device.mjs](../iot/local/v1-light-device.mjs) |
| Pi 4（`music-01`）音響播放執行端（`mpv` IPC） | 已在 Pi 4 以 `mpv`（`alsa/plughw:CARD=Headphones`）實測通過（2026-12-10～12-11） | [iot/local/v1-music-executor.mjs](../iot/local/v1-music-executor.mjs)、[iot/local/v1-music-device.mjs](../iot/local/v1-music-device.mjs) |

---

## 二、給隊友 A（Vision）的 s1 握手＋觸控 v2 對接指南

### 1. 必守原則
- **所有發布訊息一律使用 QoS 1、`retain=false`**。
- **視覺端只輸出 `zone`（`left`/`right`/`null`）、`press_id`、左眼游標座標與觸控狀態**（`hover / touch_down / touch_up / tracking_lost`），不寫設備動作映射。
- **版本區隔**：s1 握手（`hello / ready / ack`）與 d1 設備命令／回報維持 `schema_version=1`；觸控事件必須為 **`schema_version=2`**（收到 v1 一律拒收）；MQTT topic 路徑沿用 `ghosttouch/v1/<device_id>/*`。
- **跨機時鐘不需同步**：三步握手的新鮮度由 IoT 接收端單調時鐘（5000 ms）自行計時，不依賴筆電與 Pi 時鐘一致。
- **硬體端預設拒絕 `source="simulated"`**：真實視覺程式請送 `source="vision"`。

### 2. 三步握手順序（每次程式啟動或 MQTT 重連都要重跑）
1. 產生全新 UUID 作為 `session_id`，先訂閱 `ghosttouch/v1/desk-01/session/ready`（QoS 1）。
2. 發布 `hello` 至 `ghosttouch/v1/desk-01/session/hello`：
   ```json
   {
     "schema_version": 1,
     "device_id": "desk-01",
     "session_id": "<新 UUID>",
     "source": "vision",
     "mode": "surface_touch",
     "timestamp_ms": 1730000000000
   }
   ```
3. 收到 `session/ready` 後，核對 `device_id / session_id / source` 並取出 `handshake_nonce`，於 5000 ms 內發布 `ack` 至 `ghosttouch/v1/desk-01/session/ack`：
   ```json
   {
     "schema_version": 1,
     "device_id": "desk-01",
     "session_id": "<同上 UUID>",
     "source": "vision",
     "handshake_nonce": "<ready 回傳的 nonce>",
     "timestamp_ms": 1730000000050
   }
   ```
4. 握手完成後，送出 `ghosttouch/v1/desk-01/touch`（**`schema_version=2`**，`seq` 從 `1` 嚴格遞增）。**第一筆請先送 `hover`（`zone=null, press_id=null`）建立追蹤，再送 `touch_down`**；`touch_down`/`touch_up` 須帶 `zone`（`left`/`right`）與配對遞增的 `press_id`；`height_px` 為視差像素（可為小負值或 `null`，已刪除 `distance_mm`）；`tracking_lost` 時 `zone / x / y / height_px / confidence` 皆須為 `null`，`press_id` 帶被取消的按壓編號或 `null`。詳細欄位見 [shared/PROTOCOL.md](../shared/PROTOCOL.md)。
5. 離線協定與拒收案例驗收請執行 `python tools/check_contract.py` 與 `python -m unittest discover -s tools -p 'test_*.py' -v`（既有 `vision/mqtt_handshake_example.py` 仍為舊版 v1 參考範例，正式送出以觸控 v2 規格為準）。

---

## 三、給 B／實機上線的雙 Pi 部署檢核清單

硬體分工與完整腳位表見 [docs/HARDWARE.md](HARDWARE.md)。切勿將現場 IP、真實帳號密碼或 `flows_cred.json` 提交到 Git。

### 步驟 A：Pi 5（`desk-01`）跨機 MQTT Broker 設定
1. 在 Pi 5 安裝並確認 `mosquitto` 服務運作。
2. 複製 [iot/pi/mosquitto.pi.conf.example](../iot/pi/mosquitto.pi.conf.example) 至 `/etc/mosquitto/conf.d/magicblank.conf`，複製 [iot/pi/mosquitto.acl.example](../iot/pi/mosquitto.acl.example) 至 `/etc/mosquitto/acl`。
3. 依範本註解用 `mosquitto_passwd` 建立五組最小權限帳號：`vision`、`nodered`、`desk01`、`light01`、`music01`，設擁有者 `root:mosquitto` 與權限 `640` 後重啟 `mosquitto`。
4. 在 Pi 5 的 Node-RED 匯入 [iot/v1.flows.json](../iot/v1.flows.json)，點兩下任一 MQTT 節點 → 點「服務端」旁鉛筆圖示 ✏️（編輯 `v1 Broker`）→ 在「連接」分頁確認 IP／埠、在「安全」分頁填入 `nodered` 帳號與密碼 → 依序按 **更新 → 完成 → 部署**（帳密會存於不進 Git 的 `flows_cred.json`）。

### 步驟 B：Pi 5（`desk-01`）實體 LED（GPIO17／實體 Pin 11）啟用
> [!IMPORTANT]
> Pi 5 使用 RP1 I/O 晶片，**不適用舊版 `RPi.GPIO`**。`v1-executor.mjs` 內建系統 `gpioset`（`libgpiod`）轉接層，零原生編譯依賴。

1. 確認 LED 正極串 `330Ω` 電阻接 **GPIO17（Pin 11）**、負極接 **GND（Pin 6）**。
2. 在 Pi 5 終端機先查系統與 `gpiod` 資訊（並補錄進 [HARDWARE.md](HARDWARE.md)）：
   ```bash
   cat /etc/os-release
   gpiodetect
   gpioset --version
   ```
   確認使用者 40-pin 排針對應的 `gpiochip` 名稱（例如 `gpiochip0` 或 `gpiochip4`）與 `gpiod` 版本（`v2` 或 `v1`）。
3. 先用環境變數以**軟體模擬**測試連上 Pi 5 Broker：
   ```bash
   MQTT_HOST=127.0.0.1 GHOSTTOUCH_DEVICE_ID=desk-01 GHOSTTOUCH_LED_DRIVER=simulation node iot/local/v1-device.mjs
   ```
4. 確認通訊正常後，切換 `GHOSTTOUCH_LED_DRIVER=gpio` 啟動實機測試（請將 `<chip>` 換成步驟 2 查到的實際值）：
   ```bash
   MQTT_HOST=127.0.0.1 \
   GHOSTTOUCH_DEVICE_ID=desk-01 \
   GHOSTTOUCH_LED_DRIVER=gpio \
   GHOSTTOUCH_GPIO_CHIP=<gpiochip0 或 gpiochip4> \
   GHOSTTOUCH_GPIOD_API=v2 \
   GHOSTTOUCH_LED_GPIO_PIN=17 \
   GHOSTTOUCH_LED_ACTIVE_HIGH=true \
   node iot/local/v1-device.mjs
   ```
   此時 `state.observation` 會誠實回報 `gpio_commanded`。

### 步驟 C：Pi 5 雙軸雲台與 Pi 4（`light-01`）MG996R 安全檢核（未完成前勿啟用實體馬達）
> [!CAUTION]
> - **Pi 5 雲台**：外部電源負極與 Pi 5 GND（實體 Pin 14）目前標示「待確認」，**通電前務必先用萬用電表確認共地完成**。
> - **Pi 4（`light-01`）供電風險**：MG996R 原廠標示堵轉電流 1.4A，直接吃 Pi 4 Pin 2 5V 排針在按壓開關時可能欠壓重啟，**強烈建議改用外部獨立 5V 電源並共地**。

1. 在 Pi 4 先以軟體模擬模式測試跨機連線與 `light-01` 路由（跨機時 `readMqttConfig` 會強制要求帳密）：
   ```bash
   MQTT_HOST=<Pi5區域網IP> \
   MQTT_USERNAME=light01 \
   MQTT_PASSWORD=<實機密碼> \
   GHOSTTOUCH_LIGHT_DEVICE_ID=light-01 \
   GHOSTTOUCH_SERVO_DRIVER=simulation \
   node iot/local/v1-light-device.mjs
   ```
2. 啟用實體馬達（2026-12-10 已在 Pi 4 實測，紀錄見 [TESTING.md](TESTING.md)）：
   - 馬達由外部電池盒供電，電池－要與 Pi 4 GND 共地（目前接實體 34 腳），訊號接 GPIO13（實體 33 腳）。Pi 4 需有系統套件 `python3-lgpio`（`sudo apt install python3-lgpio`）。
   - 先用 `python3 iot/servo_press.py --rest-us <起點> --press-us <按壓>` 預覽，再加 `--execute` 實際轉一次，目視找出起點與按壓脈寬（目前為 1200／1900 µs）。
   - 以 hardware driver 啟動。每次命令同步執行一次 `iot/servo_press.py`，脈波送完才回報 applied，失敗則回報 failed：
     ```bash
     MQTT_HOST=<Pi5 主機名或 IP> MQTT_USERNAME=light01 MQTT_PASSWORD=<實機密碼> \
     GHOSTTOUCH_SERVO_DRIVER=hardware GHOSTTOUCH_SERVO_POWER_VERIFIED=true \
     GHOSTTOUCH_SERVO_GPIO_PIN=13 GHOSTTOUCH_SERVO_REST_US=1200 GHOSTTOUCH_SERVO_PRESS_US=1900 \
     GHOSTTOUCH_SERVO_HOLD_MS=400 GHOSTTOUCH_SERVO_SETTLE_MS=1000 \
     node iot/local/v1-light-device.mjs
     ```
   - 脈寬限制在 1000～2000 µs，hold／settle 限制在 100～1000 ms，未設定時拒絕啟動。程式無法感測角度、推力或電燈是否切換，`observation` 回報 `servo_commanded`。
   - 教室電燈開關假設為按一下切換：IoT 不保存燈的狀態。若改用兩段式開關，需另行調整命令格式。

### 步驟 D：Pi 4（`music-01`）音響播放執行端啟用

音響 3.5 mm 音源線與 USB 供電接在 Pi 4（2026-12-10 已確認 `aplay -D plughw:CARD=Headphones` 可出聲）。與 `v1-light-device.mjs` 分開獨立執行，按燈與播音樂互不阻塞。

1. **在 Pi 5 新增第五個 `music01` 帳號並更新 ACL**：
   ```bash
   sudo mosquitto_passwd /etc/mosquitto/passwd music01
   sudo cp iot/pi/mosquitto.acl.example /etc/mosquitto/acl
   sudo chown root:mosquitto /etc/mosquitto/passwd /etc/mosquitto/acl
   sudo chmod 640 /etc/mosquitto/passwd /etc/mosquitto/acl
   sudo systemctl reload mosquitto
   ```
2. **在 Pi 5 更新 Node-RED 流程**：重啟 Node-RED 載入新版 `v1-session.mjs`／`settings.cjs`，重新部署新版 [iot/v1.flows.json](../iot/v1.flows.json)（已加入 `music-01/command` 與 `music-01/state`）。
3. **在 Pi 4 安裝 `mpv` 並準備本機音訊檔**（`data/music/` 不進 Git）：
   ```bash
   sudo apt update && sudo apt install -y mpv
   mkdir -p data/music
   # 將要展示的 .mp3（或 .wav/.ogg/.m4a/.flac）放進 data/music/
   ```
4. **先以軟體模擬測試跨機連線**（不開 `mpv`）：
   ```bash
   MQTT_HOST=magicblank.local \
   MQTT_USERNAME=music01 \
   MQTT_PASSWORD='<music01 密碼>' \
   GHOSTTOUCH_MUSIC_DEVICE_ID=music-01 \
   GHOSTTOUCH_MUSIC_DRIVER=simulation \
   node iot/local/v1-music-device.mjs
   ```
5. **切為 `mpv` 實機播放**（右鍵短按播／暫停、長按 3 秒立刻切下一首並循環歌單）：
   ```bash
   MQTT_HOST=magicblank.local \
   MQTT_USERNAME=music01 \
   MQTT_PASSWORD='<music01 密碼>' \
   GHOSTTOUCH_MUSIC_DEVICE_ID=music-01 \
   GHOSTTOUCH_MUSIC_DRIVER=mpv \
   GHOSTTOUCH_MUSIC_DIR=data/music \
   GHOSTTOUCH_AUDIO_DEVICE=alsa/plughw:CARD=Headphones \
   GHOSTTOUCH_MUSIC_VOLUME=80 \
   node iot/local/v1-music-device.mjs
   ```
   實測同時按燈與播音樂時，建議執行 `vcgencmd get_throttled` 確認維持 `0x0`。

---

## 四、常用驗證與啟動指令總表

### 契約檢查與全部單元測試（不需硬體、不需開 Broker）
```powershell
python tools/check_contract.py
python tools/simulate_touch.py
python -m unittest discover -s tools -p 'test_*.py' -v
node --test iot/simulation.test.mjs iot/local/mapping.test.mjs iot/local/mock-device.test.mjs iot/local/command-tracker.test.mjs iot/local/dashboard-bridge.test.mjs iot/local/v1-session.test.mjs dashboard/bridge-state.test.mjs dashboard/demo-logic.test.mjs
```

### Windows 本機 s1 握手＋v2 觸控端到端自動驗收（需先啟動 Broker 與已匯入 `iot/v1.flows.json` 的 Node-RED）
```powershell
# 終端機 A：Pi 4 light-01 Servo 模擬執行端（驗收 light_toggle 按壓開關命令）
npm.cmd --prefix iot/local run v1-light-device

# 終端機 B（選用）：Pi 5 desk-01 LED 模擬執行端
npm.cmd --prefix iot/local run v1-device

# 終端機 C：執行 7 項 s1 握手與 v2 觸控自動驗收
npm.cmd --prefix iot/local run v1-session-check
```

### Windows 本機終端機速查與重開機快速啟動
詳見 [docs/TERMINAL_CHEATSHEET.md](TERMINAL_CHEATSHEET.md)（各終端機用途、Node-RED 重啟方式與情境啟動清單）及 [iot/local/README.md](../iot/local/README.md#重新開機後快速啟動本機全鏈路模擬)。

---

## 五、交接待辦清單
- [x] 觸控協定 v2 與視覺端 s1 握手＋v2 觸控於 Pi 5 實機對接完成（2026-12-10）。
- [x] 音響與 mp3 播放定案於 Pi 4（`music-01`，`mpv` IPC）並完成右鍵短／長按實測（2026-12-10）。
- [x] Pi 5 `GPIO17`（`gpiochip0`）實體 LED 實測完成並記入 [docs/TESTING.md](TESTING.md)（2026-12-11）。
- [x] Pi 4 MG996R 改用電池供電並共地，相機按左鍵可驅動馬達（2026-12-10）。
- [ ] 審查並合併 PR #13（`feature/press-led` 按下指示燈），並將兩台 Pi 切回最新 `main`（見 [DEMO_CHECKLIST.md](DEMO_CHECKLIST.md)）。
- [ ] 補填兩台 Pi 的 OS／RAM／實際主板電源與相機型號至 [docs/HARDWARE.md](HARDWARE.md)。
- [ ] 手持擺臂實際按教室電燈開關，確認推力足夠。

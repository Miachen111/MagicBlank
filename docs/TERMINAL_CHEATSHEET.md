# 本機終端機速查與重啟指南（Windows／PowerShell）

這份筆記給你隨時查閱「每個終端機在做什麼」與「怎麼重啟」，**所有指令都在專案根目錄（`MagicBlank/`）執行**。

> 本機皆為前景模擬程序（未註冊 Windows 服務，重開機後會全關），**未做硬體實測**。

---

## 一、怎麼重啟 Node-RED？

1. 找到正在跑 Node-RED 的終端機（畫面有印 `Server now running at http://127.0.0.1:1880/`）。
2. 點一下該終端機視窗，按 **`Ctrl + C`**。
3. 若跳出 `終止批次工作 (Y/N)?`，輸入 **`Y`** 後按 Enter。
4. 重新執行啟動指令：
   ```powershell
   npm.cmd --prefix iot/local run node-red
   ```
5. 看到 `Started flows` 後，回瀏覽器按 **`F5`** 重新整理 <http://127.0.0.1:1880/> 即完成。

- **Broker 終端機不用關**，只需要重啟 Node-RED 這一個。
- **何時需要重啟？** 改過 `iot/local/settings.cjs`、`iot/local/*.mjs` 或 `shared/buttons.json` 時要重啟；如果只是在 Node-RED 網頁裡改節點，點右上角 **Deploy** 就好。

---

## 二、每個終端機分別負責什麼？

| 終端機 | 角色 | 一句話用途 | 執行指令（在專案根目錄貼上） | 要不要保持開啟 |
| --- | --- | --- | --- | --- |
| **終端機 1** | MQTT Broker（Mosquitto） | 郵局中繼站（`127.0.0.1:1883`），幫所有程式互傳 MQTT 訊息 | `& '.\data\local-tools\mosquitto-2.1.4\mosquitto.exe' -c '.\iot\local\mosquitto.conf' -v` | **要**（最先開、一直開著） |
| **終端機 2** | Node-RED | 流程大腦（<http://127.0.0.1:1880/>），負責握手、去重、按鈕映射與回報逾時 | `npm.cmd --prefix iot/local run node-red` | **要** |
| **終端機 3A** | 模擬 LED（網頁練習用） | 接 `ghosttouch/test/desk-01/*`，給網頁控制台與練習分頁用 | `npm.cmd --prefix iot/local run mock-device -- --follow-simulated-sessions` | 測網頁控制台時**要** |
| **終端機 3B** | v1 模擬 LED（選用） | 接 `ghosttouch/v1/desk-01/*`，模擬 Pi 5 LED 執行端 | `npm.cmd --prefix iot/local run v1-device` | 測 `desk-01` LED 時才開 |
| **終端機 3C** | v1 模擬電燈開關（正式握手用） | 接 `ghosttouch/v1/light-01/*`，給 `iot/v1.flows.json` 與 `v1-session-check` 驗收用 | `npm.cmd --prefix iot/local run v1-light-device` | 測正式 v1／v2 握手時**要** |
| **終端機 3D** | v1 模擬音樂播放端（選用） | 接 `ghosttouch/v1/music-01/*`，模擬 Pi 4 音響 `play_pause`／`next_track` | `npm.cmd --prefix iot/local run v1-music-device` | 測 `music-01` 播放路由時開 |
| **終端機 4** | 網頁控制台伺服器 | 提供 <http://127.0.0.1:8000/dashboard/> 網頁（不能直接雙擊 HTML） | `python -m http.server 8000 --bind 127.0.0.1` | 開網頁控制台時**要** |
| **終端機 5** | 一次性測試指令 | 送模擬事件或跑自動驗收，**跑完會自動結束** | 見下方「常用一次性測試指令」 | **不用**（用完就回提示字元） |

---

## 三、看你想做哪件事，照清單開終端機（直接複製貼上）

### 情境 A：玩網頁控制台全鏈路模擬（滑鼠按按鈕 → Node-RED → 模擬 LED）

開 **4 個常駐終端機**，依序貼上並保持開啟：

**終端機 1（MQTT Broker）**
```powershell
& '.\data\local-tools\mosquitto-2.1.4\mosquitto.exe' -c '.\iot\local\mosquitto.conf' -v
```

**終端機 2（Node-RED）**
```powershell
npm.cmd --prefix iot/local run node-red
```

**終端機 3A（練習用模擬 LED，跟隨模擬 session）**
```powershell
npm.cmd --prefix iot/local run mock-device -- --follow-simulated-sessions
```

**終端機 4（網頁控制台伺服器）**
```powershell
python -m http.server 8000 --bind 127.0.0.1
```

- 瀏覽器開 <http://127.0.0.1:8000/dashboard/> → 點 **「連接本機 Node-RED」**。
- Node-RED 需已匯入並 Deploy `iot/dashboard.flows.json`（只需匯入一次）。

---

### 情境 B：驗證正式 s1 三步 Session 握手＋v2 觸控（`iot/v1.flows.json`）

開 **3 個常駐終端機**（若要同時測 Pi 5 `desk-01` LED 可多開 3B），依序貼上並保持開啟：

**終端機 1（MQTT Broker）**
```powershell
& '.\data\local-tools\mosquitto-2.1.4\mosquitto.exe' -c '.\iot\local\mosquitto.conf' -v
```

**終端機 2（Node-RED）**
```powershell
npm.cmd --prefix iot/local run node-red
```

**終端機 3C（Pi 4 `light-01` v1 模擬電燈執行端，`v1-session-check` 必開）**
```powershell
npm.cmd --prefix iot/local run v1-light-device
```

**終端機 3B（選用：Pi 5 `desk-01` v1 模擬 LED 執行端）**
```powershell
npm.cmd --prefix iot/local run v1-device
```

- 首次使用先開 <http://127.0.0.1:1880/> → `Ctrl + I` 匯入 `iot/v1.flows.json` 到「新流程」→ 按右上角 **Deploy**，確認左側 MQTT 節點都變綠色 `connected`。
- 再開 **終端機 5（一次性驗收，跑完會自動結束）**：
  ```powershell
  npm.cmd --prefix iot/local run v1-session-check
  ```
  看到 `PASS: 7/7 s1 handshake + v2 touch checks.` 即通過。

---

## 四、常用一次性測試指令（都在終端機 5 跑）

```powershell
# 確認 Broker 有沒有通
npm.cmd --prefix iot/local run mqtt-check

# 送 v2 模擬觸控事件（預設依 shared/events.example.json；可用 --zone left|right 或 --duplicate-down）
npm.cmd --prefix iot/local run publish-events
npm.cmd --prefix iot/local run publish-events -- --zone left
npm.cmd --prefix iot/local run publish-events -- --zone right
npm.cmd --prefix iot/local run publish-events -- --duplicate-down

# 跑 s1 握手＋v2 觸控 7 項自動驗收（需先開終端機 1、2、3C）
npm.cmd --prefix iot/local run v1-session-check

# 離線檢查協定與全部單元測試（不需要開 Broker 或 Node-RED）
python tools/check_contract.py
python -m unittest discover -s tools -p "test_*.py" -v
python -m unittest tests/test_mqtt_publisher.py tests/test_pan_tilt.py -v
node --test iot/simulation.test.mjs iot/local/mapping.test.mjs iot/local/mock-device.test.mjs iot/local/command-tracker.test.mjs iot/local/dashboard-bridge.test.mjs iot/local/v1-session.test.mjs dashboard/bridge-state.test.mjs dashboard/demo-logic.test.mjs
```

---

## 五、分不清哪個終端機在跑什麼？看畫面關鍵字

- 有 `mosquitto`、`1883` → **終端機 1（Broker）**
- 有 `Server now running at http://127.0.0.1:1880/` → **終端機 2（Node-RED）**
- 有 `READY: mock LED executor` → **終端機 3A（練習用模擬 LED）**
- 有 `READY: v1 LED executor` → **終端機 3B（v1 模擬 LED）**
- 有 `READY: v1 light-01 Servo executor` → **終端機 3C（v1 模擬電燈）**
- 有 `READY: v1 music-01 audio executor` → **終端機 3D（v1 模擬音樂）**
- 有 `Serving HTTP on 127.0.0.1 port 8000` → **終端機 4（網頁伺服器）**

收工全部關閉：在各終端機按 **`Ctrl + C`**（若詢問 `終止批次工作 (Y/N)?` 就按 **`Y`**）。

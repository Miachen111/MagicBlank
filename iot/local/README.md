# Windows 本機 MQTT／Node-RED 練習｜B

本文件包含本機 MQTT 收發、Node-RED 事件觀察、模擬按鈕映射、獨立模擬 LED 執行端、Node-RED 映射串接，以及透過 Node-RED 內建 WebSocket 橋接本機網頁控制台。尚未接入正式來源、正式 session 握手或實體設備；未做硬體實測。

## 本機已準備的內容

- `mosquitto.conf`：只監聽 `127.0.0.1:1883`，不保存訊息；本機練習允許匿名連線。
- `settings.cjs`：Node-RED 只監聽 `127.0.0.1:1880`；啟動指令將 userDir 指到專案 `data/node-red-local/`。
- `mqtt-check.mjs`：兩個獨立用戶端，以 QoS 1、retain=false 完成收發。每次使用新的 `ghosttouch/test/<UUID>/ping`，不發布 touch 或 command。
- `../flows.json`：可匯入的 `mqtt in → json → debug` 觀察流程；只訂閱本機測試 topic，沒有設備輸出。
- `publish-events.mjs`：讀取共用五筆 v2 範例，更新 session、seq、timestamp 後，發送到 `ghosttouch/test/desk-01/touch`；不使用正式設備 touch／command topic。
- `../mapping.flows.json`／`mapping.mjs`：在觀察流程之外，加入手動開始、固定 session、v2 事件檢查、去重與依 `zone` 的按鈕映射；只顯示決策，不執行設備。
- `../device.flows.json`／`command-tracker.mjs`：把 `light_toggle` 映射決策轉成本機 d1 模擬 LED 命令，發送到 Broker 並等待對應 `state` 回報，以 `PASS`／`FAIL` 顯示配對或逾時結果。
- `../dashboard.flows.json`／`dashboard-bridge.mjs`：以 Node-RED 內建 WebSocket（`/ws/magicblank`）雙向橋接本機網頁控制台與模擬 MQTT／LED 執行端（含 `music_control` 長按掃描），無需額外 npm 套件。
- `../v1.flows.json`／`v1-session.mjs`／`v1-executor.mjs`／`v1-device.mjs`／`v1-light-executor.mjs`／`v1-light-device.mjs`／`v1-session-check.mjs`：正式 `ghosttouch/v1/<device_id>/*` 三步 Session 握手（s1，`schema_version=1`）、v2 觸控事件驗證與雙機路由（`light_toggle` 送 `press_switch` 給 `light-01`，`music_control` 區分短按／長按）、預設拒絕 `simulated` 閘門、軟體模擬驅動邊界與 7 項自動驗收。
- `package.json`／`package-lock.json`：鎖定 Node-RED 與 MQTT.js 及解析後的依賴；安裝時停用安裝腳本。

Mosquitto 執行檔、Node-RED 私人執行資料與 npm 套件位於 Git 忽略範圍，不能靠 clone 自動取得。

## 重新開機後快速啟動（本機全鏈路模擬）

以下皆為前景練習程序，未註冊 Windows 服務，重新開機後需重新啟動。若已完成本機環境準備與流程匯入，從**專案根目錄**開 4 個 PowerShell 終端機依序執行並保持開啟（若自行安裝 Mosquitto，終端機 1 的執行檔路徑請改為實際位置）：

### 終端機 1：啟動 MQTT Broker

```powershell
& '.\data\local-tools\mosquitto-2.1.4\mosquitto.exe' -c '.\iot\local\mosquitto.conf' -v
```

### 終端機 2：啟動 Node-RED

```powershell
npm.cmd --prefix iot/local run node-red
```

### 終端機 3：啟動模擬 LED 執行端（跟隨模擬 session 模式）

```powershell
npm.cmd --prefix iot/local run mock-device -- --follow-simulated-sessions
```

看到 `READY: mock LED executor; session=follow-simulated-sessions (local prototype)` 即完成待命。

### 終端機 4：啟動網頁控制台伺服器

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

啟動後開啟 <http://127.0.0.1:8000/dashboard/> 並點「連接本機 Node-RED」（首次使用須先在 <http://127.0.0.1:1880/> 匯入並 Deploy `iot/dashboard.flows.json`）。結束練習時，在各終端機按 `Ctrl+C` 停止。**僅為本機模擬環境，未做硬體實測。**

## 第一次操作：開三個終端機

以下都從專案根目錄執行。前兩個終端機須保持開啟；它們是前景練習程序，未註冊 Windows 服務。

### 終端機一：啟動 Broker

```powershell
& '.\data\local-tools\mosquitto-2.1.4\mosquitto.exe' -c '.\iot\local\mosquitto.conf' -v
```

目前電腦已備妥上述本機執行檔。不要同時再啟動另一個使用 1883 的 Broker。

### 終端機二：啟動 Node-RED

```powershell
npm.cmd --prefix iot/local run node-red
```

瀏覽器開啟 <http://127.0.0.1:1880/>。應看到空白編輯器，目前尚未建立 MQTT 節點。使用 `npm.cmd` 可避免 PowerShell 執行原則攔下 `npm.ps1`，不需修改系統執行原則。

### 終端機三：確認 MQTT 收發

```powershell
npm.cmd --prefix iot/local run mqtt-check
```

預期：

```text
PASS: 2 MQTT clients connected; QoS 1 non-retained publish/subscribe received.
Simulated transport check only; no touch, command, GPIO or hardware actions.
```

這個 PASS 不代表 Node-RED 已接上 MQTT，也不代表 LED 整合成功。程式最多等待 8 秒；連線失敗不自動重連或補送。

完成後，在終端機一與二各按 `Ctrl+C`；若 npm 詢問是否終止批次工作，選擇 `Y`。

## 下一步：在 Node-RED 觀察四種事件

確認 Broker 與 Node-RED 兩個終端機都保持運作，再依序操作：

1. 開啟 <http://127.0.0.1:1880/>。若已有自己的節點，先用右上選單 Export 匯出所有流程備份到 `data/`，不要覆蓋既有工作。
2. 按 `Ctrl+I`，選擇匯入檔案，開啟專案內的 `iot/flows.json`。匯入到新分頁；看到「B｜本機模擬事件觀察」分頁即可，不要重複匯入同一組節點。參考 [官方匯入說明](https://nodered.org/docs/user-guide/editor/workspace/import-export)。
3. 確認三個節點連成 `本機模擬觸控 → JSON 文字轉物件 → 模擬事件（展開 payload）`。
4. 點右上角 Deploy，等待 MQTT 節點顯示綠色 connected。右側開啟 Debug 面板，確認綠色 debug 節點是啟用狀態，面板篩選包含目前流程或所有節點。
5. 在第三個終端機，從專案根目錄執行：

```powershell
npm.cmd --prefix iot/local run publish-events
```

終端機會依序列出 5 筆 v2 範例事件（`#1 hover`、`#2 touch_down left`、`#3 touch_up left`、`#4 touch_down right`、`#5 tracking_lost`）。`SENT` 只代表 Broker 已確認收到，必須再看 Node-RED Debug 確認流程收訊。

6. Debug 應出現五筆物件。展開檢查 `schema_version=2`、`source=simulated`、同一個 `session_id`、`seq=1～5`、`zone` 與 `press_id`；最後一筆 `tracking_lost` 的 `zone`／`x`／`y`／`height_px`／`confidence` 都是 `null`，`press_id` 為被取消的按壓編號 `2`。範例中的 `height_px` 是模擬視差像素，不是毫米或接觸門檻。

| 節點 | 本次設定 | 學習重點 |
| --- | --- | --- |
| mqtt in | Broker 127.0.0.1:1883；topic `ghosttouch/test/desk-01/touch`；QoS 1；輸出 UTF-8 文字 | 訂閱 topic 並接收 MQTT 訊息 |
| json | `msg.payload`；固定轉成 JavaScript 物件 | 將 JSON 文字變成可讀取欄位的物件 |
| debug | 顯示 `msg.payload`；啟用右側面板輸出 | 觀察事件內容 |

這條流程只做接收、轉換與顯示。JSON 節點尚未設定協定 schema 驗證，不能據此宣稱舊 session、重送、無效觸控已被拒絕。它沒有 GPIO／command 節點，不控制設備。日後接正式來源前，另加驗證、session 握手、去重與按鈕映射。

如果沒有訊息，先確認 mqtt in 顯示 connected、已按 Deploy、Debug 篩選正確，且發送程式與節點的 topic／Broker 相同。發送程式預設用 127.0.0.1:1883；若設定了 MQTT_HOST／MQTT_PORT，節點設定也須同步。600 ms 發送間隔只是方便觀察，不是實測延遲。

### 本階段實際驗證｜2026-12-08

- 在獨立 `127.0.0.1:1881` Node-RED 與 `data/node-red-observe-qa-*` userDir 載入同一份範例，測試副本的 debug 另外啟用終端機輸出。
- 發送四筆共用模擬事件；確認 JSON 後的 debug 收到四筆物件，事件順序、seq、source 與 lost 清空資料均符合預期。
- 比對使用者原本 `127.0.0.1:1880/flows`，驗證過程未改動該流程；測試副本已停止。既有 1880／1883 程序保留運作。
- 尚未代操作瀏覽器匯入／Deploy 或目視檢查 Debug 面板，請依上方步驟完成。未做硬體實測。

## 再下一步：驗證與模擬按鈕映射

先完成上一節的四筆事件觀察。本節沿用 `simulation.mjs` 的檢查與狀態機，不修改共用事件協定。

1. 先從 Node-RED 選單 Export 匯出所有現有流程，備份到 `data/`。
2. **重啟 Node-RED**：在執行 Node-RED 的終端機按 `Ctrl+C`（若詢問終止批次工作，選 `Y`），再執行 `npm.cmd --prefix iot/local run node-red`。Broker 的終端機繼續運作。`settings.cjs` 新增了映射模組與共用按鈕載入，僅按 Deploy 不會重新讀取設定檔。
3. 瀏覽器重新整理 <http://127.0.0.1:1880/>，按 `Ctrl+I` 匯入 `iot/mapping.flows.json`，選「新流程」。出現「B｜模擬按鈕映射」分頁後按 Deploy。原本的觀察分頁保留，不要重複匯入同一份流程。
4. 等本分頁的 MQTT 節點顯示 connected，點「開始接收模擬（每輪先點）」節點左側的小方鈕。映射節點應顯示「等待新 session 的第一筆 hover」。
5. 清空 Debug 面板並將篩選設為目前流程，再從根目錄執行：

```powershell
npm.cmd --prefix iot/local run publish-events
```

「按鈕映射（非執行回報）」只應新增一筆（右鍵 `touch_down` 後接 `tracking_lost` 被取消）：

```text
zone: "left"
press_id: 1
action: "light_toggle"
source: "simulated"
executed: false
```

各事件仍可在「接收紀錄／拒絕原因」看到；`hover`、`touch_up`（左鍵）與 `tracking_lost` 不產生映射動作。`executed=false` 表示尚未執行設備，並非實體電燈動作回報。

每執行一輪指令前，**都先點一次「開始接收模擬」**，因為發送程式每次產生新的 session，而接收端不會因收到另一個 session 自動切換。

### 依序練習情境

每一列都先點開始、清空 Debug，再執行對應指令：

| 情境 | 根目錄指令 | 預期 |
| --- | --- | --- |
| 預設左鍵 (`light_toggle`) | `npm.cmd --prefix iot/local run publish-events` | 一筆 `zone="left"`、`action="light_toggle"`、`executed=false` |
| 強制全部送右鍵 (`music_control`) | `npm.cmd --prefix iot/local run publish-events -- --zone right` | 第 2～3 筆短按於 `touch_up` 產生 `action="music_play_pause"`；第 4～5 筆因 `tracking_lost` 取消無動作 |
| 重送按下 | `npm.cmd --prefix iot/local run publish-events -- --duplicate-down` | 重複的 `touch_down` 被拒收，診斷顯示「重複或倒序事件」 |

若未先點開始就重跑，看到「不是目前模擬工作階段」或「請先點開始接收模擬」是本節預期行為。若看到「請先停止並重新啟動專案 Node-RED」，請回到第 2 步；若修改 `shared/buttons.json`，也須重啟以重新讀取。

### 邏輯與限制

- `settings.cjs` 的 `functionGlobalContext` 載入本機模組與按鈕 JSON，Function 的 On Start 等待模組就緒；Node-RED 使用記憶體 context，不把接收狀態存成永久配置。參考 [官方 Function 說明](https://nodered.org/docs/user-guide/writing-functions)。
- Function 的第一輸出只送映射決策，第二輸出顯示接收／拒絕紀錄。使用者尚未匯入前，本次 AI 驗證沒有更動 1880 的既有流程。
- 點開始後，只綁定第一筆合法、seq=1 的 hover；之後固定該 session，並按 device／session／seq 去重。同按壓只命中一次，釋放後才能再操作。遺失追蹤會取消按壓，須建立 hover／釋放狀態才可再按下。
- MQTT Status 節點在連線狀態切換時清除綁定與按壓，重連後須手動開始；retained、無效格式／深度與時間無效資料也取消接收，須手動開始。
- 兩端限同一台 Windows。接收端以本機時間拒絕未來或超過 5 秒的事件；5 秒是本機展示的有效期限，不是量測結果或接觸門檻，不能套用到時鐘不同步的跨機環境。
- 手動開始後綁定第一個 hover 只是本機教學流程，**不是正式 session 握手或完整防重播保證**。尚未實作 MQTT 設備命令／回報、真實來源、GPIO 或執行端去重；不可把這個流程接到真實設備執行端。

### 本階段實際驗證｜2026-12-08

- `node --test iot/local/mapping.test.mjs iot/simulation.test.mjs`：12 項通過；共用協定檢查通過。
- 獨立 1881 Node-RED 測試：同一 session／seq 重送 down，只映射一次 led_on；另一 session 未手動開始時被拒收；重新開始後可映射 led_off；Servo 不映射。
- 測試輸出只有兩筆決策（led_on／led_off），`executed` 均為 false。測試副本已停止；原本 1880 的流程比對保持相同，1880／1883 程序繼續運作。
- 本次未操作瀏覽器匯入／Deploy；畫面驗收由使用者依步驟完成。未做硬體實測。

## 命令／回報第一小步：先讀草案

目前按鈕映射只產生決策。介面已整理於 [協定草案](../../shared/PROTOCOL.md) 與 [四組人工範例](../../shared/device-messages.draft.example.json)，待 A／B 審查；下節的獨立模擬執行端已使用草案，尚未接入 Node-RED 映射或控制台。

1. 在 VS Code 開啟 `shared/device-messages.draft.example.json`，找到第一組 `led_on_applied`。
2. `command` 是要求：`action=set`、`value=true` 表示請把 LED 設為開。
3. `state` 是回報：必須具有相同 command_id／device_id／session_id／source。`result=applied`、`reported_state.led=true`、`observation=simulation` 表示模擬狀態已設為開，不能當作實體亮滅證據。
4. 對照第二組 `led_off_applied`：命令 value 與回報 led 都是 false；這是另一筆命令，所以 command_id 也不同。
5. 對照失敗與拒絕案例：error 有代碼；LED 狀態未知時保留 null。控制台的「逾時」則是沒有收到對應回報，不能偽造一筆設備 failed 訊息。
6. 從根目錄執行：

```powershell
python tools/check_contract.py
```

預期看到三行：

```text
PASS: 5 v2 example events and two zone buttons
PASS: 4 device draft cases (examples only; pending team review)
PASS: 2 session handshake draft cases (examples only; pending team review)
```

本步 PASS 只代表觸控與設備草案範例格式一致，不是命令傳輸或設備執行成功。整個 JSON 檔是學習／審查資料，不要把它匯入 Node-RED 或當成 MQTT 命令發布。timestamp=0 和 demo 識別字均為人工範例。

2026-12-08：上述檢查、四種離線觸控模擬，以及 `python -m unittest discover -s tools -p test_device_draft.py -v` 的 6 項檢查器測試通過；未做硬體實測。後續實作需以明確的 PASS／FAIL 驗收命令與回報配對、同 ID 重送、錯誤回報與等待逾時，不能只看 Debug 中是否出現 Object。

## 命令／回報第二小步：模擬 LED 執行端

本次先單獨驗收 `自動驗收程式 → Broker → 模擬執行端 → Broker → 自動驗收程式`。不需要重新匯入或重啟 Node-RED。重用已安裝的 MQTT.js，沒有新增套件。

### 終端機 A：啟動模擬執行端

Broker 保持開啟。另開一個終端機，從專案根目錄執行：

```powershell
npm.cmd --prefix iot/local run mock-device
```

看到下列訊息表示訂閱完成並開始待命，終端機保持開啟：

```text
READY: mock LED executor; session=local-device-practice
COMMAND: ghosttouch/test/desk-01/command
STATE: ghosttouch/test/desk-01/state
```

這個程式只保存記憶體中的 LED 開／關，初始為關。沒有 GPIO、Servo 或實體設備功能；同一桌面一次只啟動一個模擬執行端。

### 終端機 B：執行五項自動驗收

在另一個終端機，從專案根目錄執行：

```powershell
npm.cmd --prefix iot/local run mock-device-check
```

程式自動完成下列判斷，不需要從 Node-RED Object 數量自行推測：

| 項目 | 通過條件 |
| --- | --- |
| 1 LED 開 | command_id／device_id／session_id／source 都匹配；applied、led=true、simulation |
| 2 LED 關 | 相同配對檢查，applied、led=false |
| 3 重送原命令 | 回報內容與原回報完全相同，保留原 timestamp |
| 4 相同 ID 換內容 | rejected、COMMAND_ID_CONFLICT，LED 維持關 |
| 5 錯誤 session | rejected、SESSION_NOT_READY，LED 維持關 |

全部通過時最後一行：

```text
PASS: 5/5 mock-device checks. 模擬命令／回報驗收通過，未做硬體實測。
```

任何一項不符會以 FAIL 開頭並失敗退出，不能把前面部分 PASS 當作整輪成功。執行端未啟動時，示範等待期限 2000 ms 後會顯示：

```text
FAIL: 0/5 completed; 回報逾時：2000 ms 內沒有匹配回報；請確認模擬執行端顯示 READY
```

若要親手驗證這個失敗情境，先在終端機 A 按 Ctrl+C，再於 B 重跑驗收；這是預期的失敗，不代表收到一筆設備 failed 回報。完成後可重新啟動 A，再重跑 B。Node-RED 和網頁此時尚未顯示設備回報；本節結果都看終端機 B。

### 程式與設定

- `device-contract.mjs`：草案格式與 command／state 配對檢查；接受與 Python 檢查器相同的四組範例。JS 執行端對數字另限安全整數。
- `mock-led.mjs`：模擬狀態、快取與執行次數；單元測試直接確認重送不增加次數，也不把已關閉的 LED 改回開。
- `mock-device.mjs`：訂閱 command、處理、發布 state；QoS 1、retain=false，斷線即結束，不自動補送。
- `mock-device-check.mjs`：直接建立測試命令，逐項配對回報。自行產生測試用 seq，不來自先前相機或 Node-RED 觸控；這不是觸控端到端測試。
- 設定來自程序環境變數，不自動讀 .env：MQTT_HOST／MQTT_PORT 與上節相同；GHOSTTOUCH_DEVICE_ID 預設 desk-01；GHOSTTOUCH_MOCK_SESSION_ID 預設 local-device-practice。若自行調整，終端機 A／B 必須一致。
- 練習 session 是手動共用設定，不是正式 session 握手。兩個新程序重啟後不能據此宣稱完整防重播。
- 原型只接受本機 Broker、simulated、LED set。初始 retained 訊息與無效格式會忽略，不假造合法回報。
- 新命令有效期限為同機 5000 ms，允許最多 1000 ms 未來偏差，都是示範設定，不是同步量測。過期／時間異常以 COMMAND_EXPIRED／COMMAND_TIME_INVALID 拒絕。
- 最多快取 256 筆已處理命令，不淘汰；滿時 CACHE_FULL 拒絕新命令。重啟將清空狀態與快取，請配合新的練習 session；不保證跨重啟去重。
- A 顯示 `CACHED ... LED=true` 時是原命令的歷史回報，當前 LED 不會因此改回開；判讀本節以 B 的五項驗收結果為準。

### 歷史驗證紀錄｜2026-12-08（v1 時期）

- 9 項 `node --test iot/local/mock-device.test.mjs` 通過，包含快取、觸控另建 ID、錯 session、過期、時間容許界線、快取滿、模擬失敗與設定限制。
- 本機獨立 QA device_id 的 MQTT 驗收，最終版連續兩輪皆 5/5；命令確實經 Broker 到獨立執行端並收到回報。
- 執行端未啟動時確實顯示 2000 ms 逾時 FAIL，程序失敗退出。
- 初次聯調曾收到 COMMAND_EXPIRED 而失敗；當時尚未記錄 age，無法從原紀錄區分過期或未來偏差。後續拆分時間錯誤代碼、記錄 age，並增加 1000 ms 本機未來偏差容許與界線測試；最終版兩輪通過。這不是跨機時鐘同步驗證。
- QA 執行端已停止；未改使用者的 Node-RED 流程，未做硬體實測。下一節把 Node-RED 映射接到這個命令／回報路徑。

## 命令／回報第三小步：把 Node-RED 映射接到模擬 LED 執行端

本節將 `publish-events → Broker → Node-RED 映射與命令追蹤 → Broker → 模擬 LED 執行端 → Broker → Node-RED 回報配對` 串接起來，直接於 Node-RED Debug 顯示 `WAIT`／`PASS`／`FAIL`。不新增 npm 套件，不修改共用事件協定，也不接入網頁控制台或實體設備。

### 準備步驟

1. 確認 Broker（終端機一）保持運作。先從 <http://127.0.0.1:1880/> 右上選單 Export 備份現有所有流程到 `data/`。
2. **重啟 Node-RED**：在 Node-RED 終端機按 `Ctrl+C`（若詢問終止批次工作，選 `Y`），重新執行：

```powershell
npm.cmd --prefix iot/local run node-red
```

`settings.cjs` 新增了 `command-tracker.mjs`；只按 Deploy 不會重新載入設定檔。

3. 重新整理 <http://127.0.0.1:1880/>，按 `Ctrl+I` 匯入 `iot/device.flows.json` 到「新流程」。出現「B｜觸控到模擬設備」分頁後按 Deploy，等待 `本機模擬觸控` 與 `接收模擬回報` 兩個 MQTT 節點都顯示綠色 `connected`。既有「觀察」與「映射」分頁保留不需刪除；將右側 Debug 面板篩選切為「目前流程」，只看 `本輪結果（看 PASS／FAIL）`。
4. **改以跟隨模擬 session 模式啟動執行端**：若前一節固定 session 的 `mock-device` 還在執行，先按 `Ctrl+C` 停止，再執行：

```powershell
npm.cmd --prefix iot/local run mock-device -- --follow-simulated-sessions
```

看到下列訊息表示待命完成，保持終端機開啟：

```text
READY: mock LED executor; session=follow-simulated-sessions (local prototype)
COMMAND: ghosttouch/test/desk-01/command
STATE: ghosttouch/test/desk-01/state
```

`publish-events` 每輪會產生新的 UUID `session_id`，因此 Node-RED 串接需要 `--follow-simulated-sessions`。固定 session 的 `npm.cmd --prefix iot/local run mock-device` 仍保留給上一節的五項自動驗收 `mock-device-check` 使用。

### 依序驗證情境

每一列都先點「開始接收模擬（每輪先點）」左側小方鈕、清空 Debug，再從專案根目錄執行指令，觀察 `本輪結果（看 PASS／FAIL）`：

| 情境 | 操作／根目錄指令 | 預期結果 |
| --- | --- | --- |
| 1 第一次按左鍵 (`light_toggle`) | `npm.cmd --prefix iot/local run publish-events` | 先出現 `WAIT: 等待模擬 LED 開回報 (...)`，隨即出現 `PASS: 模擬 LED 已開，收到匹配回報 (...)` |
| 2 重送按下 | `npm.cmd --prefix iot/local run publish-events -- --duplicate-down` | 只出現**一次** `WAIT` 與**一次** `PASS`；第二筆重複 `touch_down` 在映射端即拒收 |
| 3 執行端停止（逾時） | 先在模擬執行端按 `Ctrl+C`，點開始後再跑 `publish-events` | 出現 `WAIT` 後約 2 秒出現 `FAIL: 回報逾時，設備狀態未知 (...)` |
| 4 固定 session 拒收（選做） | 改用不帶參數的 `mock-device`，點開始後跑 `publish-events` | 出現 `FAIL: 模擬執行端拒絕：SESSION_NOT_READY` |

若想觀察每筆 `hover`／`touch_up`／`tracking_lost` 或拒收原因，可暫時點開 `詳細接收紀錄（預設關閉）` 節點右側的啟用開關。

### 邏輯與限制

- `command-tracker.mjs`：把映射決策轉為草案 d1 的 `led set` 命令，依 `(device_id, session_id, seq)` 避免重複建立命令；送出後標為等待，核對 `command_id`、`device_id`、`session_id`、`source` 與回報內容，2000 ms 內無匹配回報即透過 Node-RED 週期掃描輸出逾時 `FAIL`，遲到回報不回寫成功狀態。
- MQTT 斷線或點擊新一輪開始時，清除待回報狀態並把已知 LED 狀態重設為未知（`null`）；離線狀態下點擊開始或送入映射都會明確輸出 `FAIL`。
- `--follow-simulated-sessions` 僅用於本機 loopback 串接展示：可接住下一個合法的新模擬 session，切換後會把舊 session 列入已退役集合，不允許切回重播，但這**不是正式 session 握手或跨機安全機制**。
- **尚未接入網頁控制台、真實相機、GPIO 或實體設備；未做硬體實測。**

### 歷史驗證紀錄｜2026-12-08（v1 時期）

- 單元測試：`node --test iot/simulation.test.mjs iot/local/mapping.test.mjs iot/local/mock-device.test.mjs iot/local/command-tracker.test.mjs` 共 28 項通過（包含 `command-tracker.test.mjs` 5 項與 `mock-device.test.mjs` 11 項）。
- 隔離端到端聯調：在獨立 loopback 埠（Broker `127.0.0.1:1885`、Node-RED `127.0.0.1:1882`）載入 `iot/device.flows.json` 副本，自動執行 7 項聯調驗證全數通過：
  - 固定 session `mock-device-check` 5/5 無回歸；
  - 固定 session 拒絕 Node-RED 隨機 session（`FAIL: 模擬執行端拒絕：SESSION_NOT_READY`）；
  - 跟隨模式下 LED 開（`WAIT → PASS`）、LED 關（`WAIT → PASS`）；
  - `--duplicate-down` 僅產生單一 `WAIT`／`PASS` 並記錄 `重複或倒序事件`；
  - `--button servo_preset` 不送命令且記錄 `按鈕停用`；
  - 停止模擬執行端後觸發 2000 ms 逾時 `FAIL`。
- 臨時 QA 程序與資料夾均已停止並清理；未改動使用者 `127.0.0.1:1880` 既有流程，未代操作瀏覽器匯入／Deploy，未做硬體實測。

## 命令／回報第四小步：以 Node-RED 內建 WebSocket 橋接網頁控制台

本節把 `dashboard/` 網頁控制台透過 Node-RED 內建 WebSocket 節點（`ws://127.0.0.1:1880/ws/magicblank`）接到本機模擬 MQTT／LED 管線。不新增 npm 套件，保留原本離線模式，未接實體設備或 GPIO。

### 準備步驟

1. 先從 <http://127.0.0.1:1880/> Export 備份現有流程到 `data/`。
2. **重啟 Node-RED**（`Ctrl+C` 後再執行 `npm.cmd --prefix iot/local run node-red`），讓 `settings.cjs` 載入 `dashboard-bridge.mjs` 與 WebSocket loopback Origin 檢查。
3. 重新整理 <http://127.0.0.1:1880/>，按 `Ctrl+I` 匯入 `iot/dashboard.flows.json` 到「新流程」，出現「B｜網頁控制台橋接」分頁後按 Deploy，等待 MQTT 節點顯示綠色 `connected`。**注意**：使用本分頁時不要同時去點「B｜觸控到模擬設備」的開始鈕，避免兩個分頁同時對同一觸控發送命令。
4. 確認模擬執行端以跟隨模式待命：

```powershell
npm.cmd --prefix iot/local run mock-device -- --follow-simulated-sessions
```

5. 啟動靜態網頁伺服器並開啟 <http://127.0.0.1:8000/dashboard/>：

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

6. 在網頁點「連接本機 Node-RED」，即可依 [控制台說明](../../dashboard/README.md) 驗證左鍵模擬切換、右鍵短按與 3 秒長按、白名單功能切換、播放共用範例、外部 `publish-events` 即時同步，以及停掉執行端後的 2 秒逾時判定。

### 限制與已執行驗證｜2026-12-08

- 僅限本機 loopback：`settings.cjs` 透過 `webSocketNodeVerifyClient` 拒絕非 `http://127.0.0.1`／`http://localhost` 的瀏覽器 `Origin`。
- 單元測試：`node --test iot/local/dashboard-bridge.test.mjs dashboard/bridge-state.test.mjs` 共 8 項通過（加計既有測試共 36 項全數通過）。
- 隔離端到端聯調（獨立 loopback 埠 Node-RED `127.0.0.1:1892`、Broker `127.0.0.1:1893`，未改動使用者 `1880` 流程）：5 項全數通過——非 loopback `Origin` 回傳 HTTP 401 拒收、瀏覽器觸控 LED 開／關經 MQTT 到模擬執行端並於前端判定 `PASS`、外部 `publish-events` 即時透過 WebSocket 同步至前端、停止執行端後廣播 2000 ms 逾時 `FAIL` 並維持未知 `null`。
- 臨時 QA 程序與目錄已清理；尚未代操作瀏覽器畫面驗收，未做硬體實測。

## 正式 v1 準備：三步 Session 握手與 Node-RED 節點

本節先行完成正式路徑（`ghosttouch/v1/<device_id>/*`）的軟體邏輯與 Node-RED 節點，方便在硬體尚未拿到手時先在本機驗證跨機防重播與來源安全閘門。目前使用軟體模擬驅動（`GHOSTTOUCH_LED_DRIVER=simulation`），待取得 Raspberry Pi 並確認實際腳位／接線後再替換為實體 GPIO 驅動；**未做硬體實測**。

### 匯入與本機驗證步驟

1. 先從 <http://127.0.0.1:1880/> Export 備份現有流程到 `data/`。
2. **重啟 Node-RED**（`Ctrl+C` 後重新執行 `npm.cmd --prefix iot/local run node-red`），讓新版 `settings.cjs` 載入 `v1-session.mjs`。Broker 保持開啟。
3. 重整 <http://127.0.0.1:1880/>，按 `Ctrl+I` 匯入 `iot/v1.flows.json` 到「新流程」，出現 **「B｜正式 v1 Session 握手與雙機路由」** 後按 Deploy，確認 5 個 `mqtt in` 節點顯示綠色 `connected`。此分頁訂閱 `ghosttouch/v1/desk-01/*` 與 `ghosttouch/v1/light-01/state`，不會干擾先前的 `ghosttouch/test/desk-01/*` 練習分頁。
4. 在新終端機啟動 `light-01` 模擬執行端（預設 `allowSimulated=false`、`driver=simulation`）：

```powershell
npm.cmd --prefix iot/local run v1-light-device
```

看到 `READY: v1 light-01 Servo executor (light-01); driver=simulation; allowSimulated=false` 即完成待命。

5. 在另一個終端機執行 7 項自動驗收（s1 三步握手 + 拒收 v1 觸控 + v2 `light_toggle` 送 `press_switch` 給 `light-01`）：

```powershell
npm.cmd --prefix iot/local run v1-session-check
```

預期最後一行顯示：

```text
PASS: 7/7 s1 handshake + v2 touch checks. 軟體模擬驗證通過，未做硬體實測。
```

### 取得硬體後再補齊的項目（不預猜規格）

- **Raspberry Pi 環境**：型號、RAM、OS 版本、Python／Node.js 版本，以及 Broker 的跨機認證／ACL 設定（請補入 `docs/HARDWARE.md`）。
- **LED 實體接線**：使用的 GPIO 腳位編號（BCM 編號）、限流電阻規格、高／低電位有效，以及實測驗證過的 Pi GPIO 套件；確認後再以 `GHOSTTOUCH_LED_DRIVER=gpio` 實作硬體驅動並回報實測狀態。
- **Servo（若後續啟用）**：型號、供電電壓／電流（外部獨立供電並共地，不由 GPIO 供電）、位置型或連續旋轉型與安全角度範圍。

### 已執行驗證｜2026-12-10（觸控事件 v2 同步）

- 契約與 Python 測試：`python tools/check_contract.py`、`python tools/simulate_touch.py`、`python -m unittest discover -s tools -p 'test_*.py' -v` 共 16 項通過。
- JS 單元測試：`node --test iot/simulation.test.mjs iot/local/mapping.test.mjs iot/local/command-tracker.test.mjs iot/local/dashboard-bridge.test.mjs iot/local/mock-device.test.mjs iot/local/v1-session.test.mjs dashboard/bridge-state.test.mjs` 共 46 項通過（涵蓋 `settings.cjs` 載入 v2 `buttons.json`、與 `tools/test_contract.py` 一致的全部事件／序列／按鈕拒收案例、`light_toggle` 每次送 `press_switch` 給 `light-01`，以及 `music_control` 短按／長按／`tracking_lost` 取消計時）。未做實機與硬體實測。

### 歷史驗證紀錄｜2026-12-08（v1 時期）

- 契約與 Python 測試：`python tools/check_contract.py` 通過（含 2 組 s1 握手草案範例）；`test_device_draft.py` 與 `test_session_draft.py` 共 10 項通過。
- JS 單元測試：`v1-session.test.mjs` 3 項通過（全部 IoT／控制台測試共 39 項通過）。
- 隔離端到端聯調（獨立 loopback 埠 Node-RED `127.0.0.1:1894`、Broker `127.0.0.1:1895`，未改動使用者 `1880` 流程）：`GHOSTTOUCH_LED_DRIVER=gpio` 明確拒絕猜測腳位並報錯退出；`v1-session-check` 7/7 全部通過；臨時 QA 程序已清理。未做硬體實測。

## 換電腦或乾淨 checkout 時準備

先安裝相容的 Node.js。Node-RED 官方目前建議 Node.js 24.x，5.x 至少需要 Node.js 22；本專案鎖定套件的 engines 要求至少 22.9。參考 [Node 版本支援](https://nodered.org/docs/faq/node-versions) 與 [Windows 說明](https://nodered.org/docs/getting-started/windows)。

從根目錄安裝專案內的套件：

```powershell
npm.cmd ci --prefix iot/local --ignore-scripts --no-audit --no-fund
```

本次 Windows 使用既有 7-Zip，將官方 Mosquitto 安裝檔解出執行檔與 DLL，沒有執行安裝程式。可用下列方式重建相同本機位置（需先備妥 7-Zip；下載來源見 [官方下載頁](https://mosquitto.org/download/)）：

```powershell
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path data/local-tools -Force | Out-Null
Invoke-WebRequest -Uri 'https://mosquitto.org/files/binary/win64/mosquitto-2.1.4-install-windows-x64.exe' -OutFile 'data/local-tools/mosquitto-2.1.4-install-windows-x64.exe'
& 'C:\Program Files\7-Zip\7z.exe' x 'data/local-tools/mosquitto-2.1.4-install-windows-x64.exe' '-odata/local-tools/mosquitto-2.1.4' 'mosquitto.exe' 'mosquitto_pub.exe' 'mosquitto_sub.exe' '*.dll' 'README-windows.txt' 'README.md' 'NOTICE.md' 'edl-v10' 'epl-v20' -aos
& '.\data\local-tools\mosquitto-2.1.4\mosquitto.exe' -h
```

也可自行依官方方式安裝 Mosquitto，再把終端機一的執行檔路徑改成實際位置。啟動時仍明確使用本專案 `mosquitto.conf`，並先確認沒有其他 Broker 占用埠。上述解出方式只在本次 Windows 環境確認可運行，其他平台採各自官方安裝方式。

## 設定範圍

本機工具直接讀程序環境變數，**不自動讀根目錄 `.env`**：

| 變數 | 使用者／預設 | 說明 |
| --- | --- | --- |
| `MQTT_HOST` | MQTT 測試／127.0.0.1 | 僅接受 loopback；與本 Broker 設定搭配時用 127.0.0.1 |
| `MQTT_PORT` | MQTT 測試／1883 | 改 Broker 設定的 listener 後，測試端也要同步 |
| `NODE_RED_PORT` | Node-RED／1880 | 可用 1024～65535 的其他可用埠 |

本機匿名設定只用於此練習。移到 Pi／LAN 時另行規劃認證、ACL、session 握手與過期事件拒收，不能只把監聽位址改成所有介面。

## 已執行驗證｜2026-12-03

| 項目 | 本次結果 |
| --- | --- |
| 平台 | Windows x64，Windows_NT 10.0.26300 |
| 版本 | Node.js 24.16.0、npm 11.13.0、Node-RED 5.0.10、MQTT.js 5.17.0、Mosquitto 2.1.4 |
| 安裝 | npm 安裝 278 個套件，使用 --ignore-scripts；不代表額外節點／其他平台已驗證 |
| MQTT 正常收發 | 兩個獨立用戶端、QoS 1、非 retained 訊息：PASS |
| Broker 未啟動 | 明確回報 `FAIL: connect ECONNREFUSED 127.0.0.1:1883`，程序失敗退出 |
| Node-RED | 編輯器 HTTP 200；讀取 /flows 確認為空陣列 |
| 監聽範圍 | netstat 確認 1880／1883 都只監聽 127.0.0.1 |
| 瀏覽器互動 | 本輪未做畫面／拖曳節點驗收；由使用者開啟編輯器確認 |
| 結束清理 | 測試程序已停止，確認兩個埠均無本次練習的監聽 |

本次下載檔的本機 SHA-256 指紋（不是官方簽章驗證結果）：

```text
034017C8F8E3B5B86BDBD971F6C5184370311058E4DE7B96A0F10204BBB9E7C8
```

尚未驗證跨機 MQTT、Broker 重啟後的重連策略、真實觸控、正式命令／回報與 GPIO。完成上方觀察流程後，再接入事件檢查與按鈕映射。

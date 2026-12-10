# GhostTouch 事件協定（觸控事件 v2）

本檔是跨模組介面依據。修改前先同步兩人，版本不相容時提升 schema_version。

## v2 變更摘要（2026-12-10，待 A／B 審查）

v1 → v2 為不相容變更，接收端只接受 `schema_version=2` 的觸控事件，收到 v1 一律拒收。

| 項目 | v1 | v2 | 原因 |
| --- | --- | --- | --- |
| 按鍵判斷 | 接收端以 x、y 對照 buttons.json 矩形 | 視覺端輸出 `zone`（left／right），接收端只看 `zone` | 視覺端以雙眼一致、空隙 blocked、按下鎖定判斷，已實測（docs/TESTING.md 2026-12-09） |
| 高度 | `distance_mm`（毫米） | 刪除；改 `height_px`（視差像素） | 未做公制雙目校正，沒有毫米值；不得把像素當毫米 |
| x、y | 桌面正規化座標 | 左眼原圖正規化座標，只供畫游標 | 尚未建立桌面座標映射 |
| 按壓識別 | 無 | `press_id` | 讓 touch_down／touch_up／tracking_lost 對應同一次按壓（規格書第 8 章） |

握手（s1）與設備命令／回報（d1）草案的訊息格式不變，其 `schema_version` 仍為 1，與觸控事件版本分開計算。

## 觸控事件

MQTT 建議 topic：`ghosttouch/v1/<device_id>/touch`（topic 路徑沿用，不隨 schema 版本改名）。不保留事件（retain=false），不得把舊觸控重播成新指令。QoS 1 可能重送。

| 欄位 | 型別／範圍 | 定義 |
| --- | --- | --- |
| schema_version | 整數 2 | 觸控事件格式版本 |
| device_id | 非空字串 | 互動桌面識別 |
| session_id | 非空字串 | 每次視覺程式啟動產生新 UUID |
| seq | 正整數 | 同一 session 嚴格遞增 |
| timestamp_ms | 非負整數 | Unix epoch 毫秒，供紀錄；不保證跨機器時鐘同步 |
| source | vision／simulated | 真實視覺或模擬資料 |
| mode | surface_touch／pinch | 表面觸控或捏合備案 |
| event | hover／touch_down／touch_up／tracking_lost | 事件種類 |
| zone | left／right 或 null | 按壓所在按鍵。touch_down、touch_up 必須為 left 或 right；hover、tracking_lost 為 null |
| press_id | 正整數或 null | 同一 session 內每次按壓遞增。touch_down 與對應 touch_up 必須相同；tracking_lost 帶被取消的按壓，沒有按壓時為 null；hover 為 null |
| x、y | 0～1 或 null | **左眼原圖正規化座標，只供畫游標，不是桌面座標，接收端不得用來判斷按鍵**；tracking_lost 時為 null |
| height_px | 有限數或 null | 指尖高出桌面視差平面的量，單位為原圖視差像素，**不是毫米**；碰桌約 0、抬起越高越大，可為小負值。只供顯示與診斷，接收端不得用來判斷碰桌；無效或 tracking_lost 時為 null |
| confidence | 0～1 或 null | 自定義品質分數，非準確率；未定義前使用 null |

非 tracking_lost 事件必須有有效 x、y。tracking_lost 的 zone、x、y、height_px、confidence 皆為 null。pinch 模式的 height_px 可為 null。

## 狀態與重送
- 碰桌判斷、空隙不觸發、按下鎖定按鍵都在視覺端完成；接收端依 `zone` 與事件執行，不重算。
- 尚未按壓：hover 可更新游標；符合條件才送一次 touch_down。
- 已按壓：可繼續 hover 更新游標，但不再次送 touch_down；離開接觸條件送一次 touch_up，zone 與 press_id 同 touch_down（按住滑到別鍵也不變）。
- tracking_lost：取消按壓且不執行設備動作；恢復後先重新建立 hover／釋放狀態，不直接按下。
- 接收端按 device_id、session_id、seq 去重。新 session、重連與來源切換要清除舊按壓狀態；正式接收端須完成 s1 握手。
- 只有即時且通過驗證的事件可執行動作。

## 按鈕設定

`buttons.json`（schema_version 2）只描述每個 zone 的預設功能，不含座標範圍；按鍵位置由視覺端本機設定決定。網頁可讓使用者改變 zone 對應的功能，但只能從下列白名單選擇：

| action | 行為（IoT 層） |
| --- | --- |
| light_toggle | 每次 touch_down 送一次「按壓開關」命令給 light-01（MG996R 壓下再回中立）；教室電燈開關為按一下切換，IoT 不需保存燈的狀態。若改接需要開／關兩個位置的開關，才需保存狀態並送明確的開／關命令 |
| music_control | 按住達 `long_press_ms` 立即切下一首；未達即放開，於 touch_up 切換播放／暫停；已切歌的同一次按壓放開時不再切換；tracking_lost 不動作 |

`long_press_ms` 預設 3000，依據：兩輪實測單次點按最長 1.97 秒（docs/TESTING.md）。這是設定值，不寫死在程式。

## 後續設備介面

建議命令 topic：`ghosttouch/v1/<device_id>/command`，執行回報：`ghosttouch/v1/<device_id>/state`。命令需 command_id，回報需對應 command_id、結果與實際狀態。命令與回報格式尚待 B 實作前共同確定，尚不屬於可用介面。

不使用 retained 動作命令。避免把模擬來源送到真實設備；硬體端預設拒絕 simulated，只有明確開啟測試模式時接受。伺服動作另受已確認的角度／速度與供電限制。

## 設備命令／回報草案 d1｜本機模擬，待 A／B 審查

**待兩人審查；本機模擬執行端、本機 Node-RED 串接流程與本機 WebSocket 網頁橋接原型已使用此草案，尚未接入真實視覺來源或實體設備。** 既有觸控格式與映射輸出不變；此處的 schema_version=1 是草案訊息版本，不能據此認定正式設備介面已定案。

完整範例：[device-messages.draft.example.json](device-messages.draft.example.json)。外層 `draft_version`、`status`、`cases` 是範例檔說明；未來 MQTT 每次只傳一個 command 或 state 物件。timestamp=0 與錯誤情境均為人工範例，不是可重播即時命令或實測結果。

### 範圍與路徑

- 只提案同一台 Windows 上的模擬 LED set；source 必須是 simulated，回報 observation 必須是 simulation。
- 練習用命令 topic：`ghosttouch/test/<device_id>/command`；回報 topic：`ghosttouch/test/<device_id>/state`。
- 兩者提案 QoS 1、retain=false；不發到正式 v1 設備 topic。
- 本節不含 Servo、GPIO、跨機部署、正式 session 握手、命令過期或重連策略；接實體設備前需另外確定與驗證。

### 命令 command：請設定 LED

| 欄位 | 型別／本草案範圍 | 用途 |
| --- | --- | --- |
| schema_version | 整數 1 | 草案訊息版本 |
| command_id | 非空字串 | 一筆命令的唯一識別；重送沿用原值 |
| device_id | 非空字串 | 對應互動桌面，例如 desk-01 |
| session_id | 非空字串 | 對應來源觸控 session |
| trigger_seq | 正整數 | 觸發命令的 touch_down.seq |
| source | simulated | 明示模擬來源 |
| device | led | 本草案只處理 LED |
| action | set | 明確設定，不使用 toggle |
| value | JSON 布林值 | true=開，false=關；不能寫成字串或數字 |
| timestamp_ms | 非負整數 | 命令紀錄時間，不代表已執行或已驗證新鮮度 |

v1 時期映射的 led_on 轉成 `action=set, value=true`；led_off 轉成 `action=set, value=false`。觸控 v2 的 `light_toggle` 對應 `light-01` 的 `device="servo", action="press_switch", value="press"`；`music_control` 對應 `music-01`（`ghosttouch/v1/music-01/command` 與 `state`）的 `device="music", action="play_pause" | "next_track", value="trigger"`（`reported_state` 回報 `{ action, playing, track }`，`observation` 為 `simulation` 或 `audio_commanded`）。同一個 `(device_id, session_id, trigger_seq)` 只能建立同一筆命令，不因重送 touch_down 換一個 command_id。

按下指示燈（IoT 層預設開啟，`GHOSTTOUCH_PRESS_LED=false` 可關閉）沿用同一格式：任一按鈕 `touch_down` 後對 `desk-01` 送 `device="led", action="set", value=true`；`touch_up`、`tracking_lost` 或模式切換結束按壓時送 `value=false`。只在亮滅狀態改變時送，`trigger_seq` 為造成改變的觸控事件 `seq`（每筆事件最多一筆指示燈命令，不違反上一條唯一性）。啟動、斷線重連或 desk-01 回報失敗後狀態視為未知，下一筆觸控事件先送一次熄。觸控事件格式不變，非破壞性變更。

### 回報 state：執行端處理後的結果

| 欄位 | 型別／本草案範圍 | 用途 |
| --- | --- | --- |
| schema_version | 整數 1 | 草案訊息版本 |
| command_id | 非空字串 | 必須對應原命令 |
| device_id、session_id | 非空字串 | 必須對應原命令，避免認錯桌面／session |
| source | simulated | 本草案只回報模擬處理 |
| result | applied／rejected／failed | 已套用模擬狀態／未執行即拒絕／嘗試處理但失敗 |
| reported_state | 只有 led 的物件 | led 為布林值或 null；未知不能填 false |
| observation | simulation | 狀態來自軟體模擬，不能宣稱實體 LED 已亮滅 |
| error | null 或非空錯誤代碼字串 | applied 必須為 null；rejected／failed 必須有代碼 |
| timestamp_ms | 非負整數 | 回報紀錄時間，不用跨機時間戳差冒充延遲 |

applied 時，reported_state.led 必須是確定的模擬布林狀態，且與 command.value 相同。其餘結果可回報已知的先前模擬狀態，或用 null 表示未知。

本機模擬原型按 command_id 去重：相同 ID 與內容回覆既有結果，不再次執行；相同 ID 換內容回報 COMMAND_ID_CONFLICT，同一觸控另建 ID 回報 TRIGGER_ALREADY_USED。快取最多保存 256 筆已處理命令，不淘汰舊 ID；滿時以 CACHE_FULL 拒絕新命令。它只保存本次程序記憶體，重啟後清空，不能宣稱跨重啟去重或完整防重播。

原型限 loopback Broker，預設使用 `GHOSTTOUCH_MOCK_SESSION_ID` 指定固定 session（預設 `local-device-practice`），錯誤 session 回報 `SESSION_NOT_READY`；本機 Node-RED 串接練習另可顯式加上 `--follow-simulated-sessions` 依序接受新的模擬 session 並退役舊 session。兩者皆屬本機練習設定，沒有實作正式 ready／session 握手。

新命令以同機時間檢查：超過 5000 ms 回報 COMMAND_EXPIRED，超前超過 1000 ms 回報 COMMAND_TIME_INVALID。這些是展示設定，不是量測結果或跨機時鐘同步保證。已存在的相同命令可直接回覆快取結果，不再次執行。初始 retained 訊息會被忽略，發送端仍須 retain=false。

快取回覆保留原本 timestamp 與當時結果。例如開啟後已關閉，再重送舊開啟命令，回覆原本的 led=true，但當前模擬 LED 仍是關。控制台不得拿已完成舊命令的歷史回報覆蓋目前狀態。

### 控制台判定

1. 建立命令後標為 pending（等待回報）；MQTT 發送成功不能標為設備成功。
2. 收到回報，先核對 command_id、device_id、session_id、source，再更新對應命令。
3. applied 且 observation=simulation：顯示「模擬 LED 已開／關」；rejected／failed 顯示錯誤代碼。
4. 展示等待期限暫提 2000 ms，從本機建立 pending 時計時。這是待審查的 UI 設定，不是量測值。期限內沒有匹配回報，顯示「回報逾時，設備狀態未知」。
5. timeout 是控制台推導的等待結果，**不放入 state.result**，也不能假造一筆設備 failed 回報。
6. 逾時不自動建立新 ID 重送。後續若允許重試，沿用相同 ID；遲到回報仍須核對身分，不得結算另一筆命令。

### 本小步驗收與共同審查

執行 `python tools/check_contract.py`，應通過既有觸控／按鈕範例與四種設備草案情境。這只代表範例格式與配對一致，**不代表命令傳輸、執行端、去重、逾時或控制台功能已完成**。

A／B 審查：session／seq 是否能追溯來源、模擬命名是否清楚、重送是否維持相同 ID、未知狀態是否保留 null，以及後續正式 session／過期拒收方案。此草案尚未獲另一位組員確認；正式定案時需同步實作、範例、接收端與文件。

## 正式 Session 握手草案 s1｜跨機防重播，待 A／B 審查

**待兩人審查；為正式 `ghosttouch/v1/<device_id>/*` 路徑提供不依賴跨機時鐘同步的三步握手與來源閘門。** 範例見 [session-handshake.draft.example.json](session-handshake.draft.example.json)。所有握手與事件訊息均使用 **QoS 1、`retain=false`**。

### 為什麼需要三步握手（`hello → ready → ack`）

- 視覺端（筆電）與 IoT 端（Raspberry Pi）不保證系統時鐘同步，不能只靠兩端 `timestamp_ms` 相減判斷新鮮度。
- 單靠 `session_id` 與 `seq` 無法阻止重連或 Pi 重啟後的舊連線重播。
- 由接收端產生一次性的 `handshake_nonce`，並在接收端自身的單調時鐘（`5000 ms` 視窗）內驗收 `ack`，可確認發送端此刻確實與本次存活中的接收端連線，舊連線重播無法猜中新的 nonce。

### 握手 Topic 與流程

| 步驟 | Topic | 方向 | 必要欄位 |
| --- | --- | --- | --- |
| 1 `hello` | `ghosttouch/v1/<device_id>/session/hello` | 視覺／發送端 → IoT 接收端 | `schema_version=1`, `device_id`, `session_id`, `source`, `mode`, `timestamp_ms` |
| 2 `ready` | `ghosttouch/v1/<device_id>/session/ready` | IoT 接收端 → 發送端 | `schema_version=1`, `device_id`, `session_id`, `source`, `handshake_nonce`, `expires_in_ms`（1000～30000，預設 5000）, `timestamp_ms` |
| 3 `ack` | `ghosttouch/v1/<device_id>/session/ack` | 視覺／發送端 → IoT 接收端 | `schema_version=1`, `device_id`, `session_id`, `source`, `handshake_nonce`, `timestamp_ms` |

### 接收端與執行端安全規則

1. **未完成握手前不啟用**：收到 `hello` 僅建立待確認握手（pending handshake），**不中斷目前使用中的 session**；必須在接收端單調時鐘 `expires_in_ms` 內收到匹配的 `ack` 才啟用新 session，並將先前的 `session_id` 列入已退役集合（不可再次啟用或重播）。
2. **首次釋放／追蹤要求**：新 session 啟用後，必須先收到 `hover`（或 `touch_up`）建立追蹤，不可由第一筆直接 `touch_down` 觸發設備；同一按壓週期仍只觸發一次，遺失追蹤需重新建立追蹤。
3. **斷線即撤銷**：接收端 MQTT 斷線時立即清除待確認握手、現行 session、按壓狀態與待回報命令；重連後必須重新完成三步握手。
4. **模擬來源預設拒收**：正式接收端與硬體執行端預設 `allowSimulated=false`，拒絕任何 `source=simulated` 的握手、觸控與命令（錯誤碼 `SIMULATED_NOT_ALLOWED`）；只有在測試環境顯式設定 `GHOSTTOUCH_ALLOW_SIMULATED=true` 時才接受模擬來源，且硬體驅動層未設定實體腳位前不得宣稱 `observation=hardware`。
5. **命令與回報相容**：正式 v1 的 `ghosttouch/v1/<device_id>/command` 與 `state` 沿用 d1 的欄位結構；真實視覺觸發時 `source="vision"`，軟體模擬執行端仍回報 `observation="simulation"`（待 Pi 實體 LED 實測後另行定義並驗證硬體回報欄位）。

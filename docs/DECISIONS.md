# 技術決策

| ID | 決定 | 原因 | 狀態 |
| --- | --- | --- | --- |
| D001 | 筆電視覺、Pi IoT | 先降低運算與整合風險 | 預設，待相機介面確認 |
| D002 | 單指與三個固定按鈕 | 三週範圍控制 | 採用 |
| D003 | A 輸出觸控、B 映射動作 | 讓兩人可獨立開發 | 採用 |
| D004 | Day 7 決定是否改用捏合 | 保留可展示成果並如實說明 | 待驗證 |
| D005 | 相機 SDK、GPIO 套件、前端框架不預選 | 型號與環境未確認 | 待確認 |
| D006 | 本機模擬 LED 命令／回報草案 d1 | 區分映射、執行與回報，讓 B 可先準備整合 | B 採用，待 A 確認對齊；未做硬體實測 |
| D007 | 正式 v1 三步 Session 握手草案 s1 | 不依賴跨機時鐘同步，防止重連／重啟重播，並預設拒收 simulated | B 採用，待 A 確認對齊；已含雙機路由與驅動骨架 |
| D008 | 雙 Pi 分工（Pi 5 `desk-01`／Pi 4 `light-01`）與供電安全閘門 | 紀錄實際硬體規劃、LED GPIO17 規劃與 MG996R 供電風險，避免未驗證即驅動 | 規劃中，待實機驗證與供電測試 |

新增決策時補上日期、負責人、依據、影響的文件與替代方案。不可把尚未驗證的假設寫成已知事實。

## D006｜2026-12-08｜待審查提案

- 負責：B；AI 協助整理，尚待 A／B 共同審查。
- 依據：本機映射已完成 LED 開／關、重送與停用區域的使用者驗證；目前只有映射決策，沒有設備執行與回報。
- 提案：先定義僅用於本機模擬的 command／state 草案，以 command_id 對應回報；LED 使用 set，未知狀態保留 null，timeout 由控制台判斷。
- 影響：shared/PROTOCOL.md 草案區、shared/device-messages.draft.example.json、tools/check_device_draft.py、tools/check_contract.py；既有觸控協定、Node-RED 流程與控制台未改介面。
- 替代方案：把 touch_down 或 MQTT 發送成功直接視為設備成功，會缺少執行證據；直接接 GPIO 則受硬體型號、接線與正式 session／過期策略未定限制。
- 驗證：2026-12-08 共用協定檢查通過，四種設備草案範例通過；`python -m unittest discover -s tools -p test_device_draft.py -v` 的 6 項檢查器測試通過；離線模擬仍輸出原本四種觸控事件。
- 後續原型：本機模擬 LED 執行端、`iot/device.flows.json`／`command-tracker.mjs` 與 `iot/dashboard.flows.json`／`dashboard-bridge.mjs`／`dashboard/bridge-state.mjs` 已使用草案完成本機 Node-RED 與網頁控制台（內建 WebSocket `/ws/magicblank`）的雙向串接；獨立 MQTT 驗收 5/5、Node-RED 映射聯調 7/7、WebSocket 橋接聯調 5/5 與 36 項 JS 單元測試均通過。限 loopback、記憶體去重與本機模擬 session 設定（`--follow-simulated-sessions` 僅為本機展示模式），未實作正式握手、跨重啟策略或硬體控制。操作與驗證紀錄見 iot/local/README.md 與 dashboard/README.md。
- 狀態：待 A／B 審查；目前只有本機模擬原型，不是正式設備介面或硬體成果。

## D007｜2026-12-08｜待審查提案

- 負責：B；AI 協助整理，尚待 A／B 共同審查。
- 依據：`shared/PROTOCOL.md` 要求正式接收端具備 session 握手與防舊連線重播機制，且筆電與 Pi 不保證時鐘同步，硬體端預設須拒絕 `source=simulated`。
- 提案：於 `ghosttouch/v1/<device_id>/session/{hello,ready,ack}` 採用一次性 `handshake_nonce` 三步握手，以接收端單調時鐘（預設 5000 ms）檢驗握手新鮮度；未完成 `ack` 不切換現行 session，切換後退役舊 session，斷線即撤銷 session；正式接收端與執行端預設 `allowSimulated=false`。
- 影響：`shared/PROTOCOL.md` 握手草案區、`shared/session-handshake.draft.example.json`、`tools/check_session_draft.py`、`tools/check_contract.py`、`iot/v1.flows.json` 與 `iot/local/` 內的 v1 接收／執行原型；既有觸控事件與本機 `ghosttouch/test/*` 練習流程不受影響。
- 替代方案：只靠跨機 `timestamp_ms` 或兩步 `hello → ready`，會受筆電／Pi 時鐘不同步或舊連線重播 `hello` 影響而誤切 session。
- 限制：目前僅以軟體模擬驅動（`observation=simulation`）與本機 loopback Broker 驗證；已補齊 Pi 5 跨機 Mosquitto 帳密／ACL 範本、Pi 5 `gpiod` LED 轉接層（回報 `observation=gpio_commanded`）、Pi 4 `light-01` MG996R 安全閘門骨架與 [docs/HANDOVER.md](HANDOVER.md) 交接手冊，尚未做硬體實測。

## D008｜2026-12-09｜規劃紀錄（待硬體實測）

- 負責：A／B 共同整理硬體分工與接線規劃。
- 依據：目前規劃由 Raspberry Pi 5（`desk-01`）負責雙目 CSI 攝影機、雙軸 MG996R 雲台（GPIO18／GPIO13，外部電源）與 LED 測試（規劃 GPIO17／Pin 11＋330Ω 電阻）；Raspberry Pi 4（`light-01`）負責電燈開關處 MG996R（規劃 GPIO13／Pin 33）。詳見 `docs/HARDWARE.md`。
- 風險與安全閘門：
  - Pi 5 外部馬達電源與 GND（Pin 14）共地標為待確認，未確認前不可通電測試雲台馬達。
  - Pi 4 目前規劃以 5V 排針（Pin 2）供電給 MG996R（原廠標示堵轉電流 1.4A），尚未驗證電流餘裕，列為待驗證風險方案，強烈建議改採外部獨立馬達電源並共地。
  - Pi 5 使用 RP1 I/O 晶片（不適用舊版 `RPi.GPIO`）；實作實體 LED／Servo 驅動前須先確認兩台 Pi 的 OS 版本、GPIO 套件與實物馬達旋轉範圍。
  - 依 MVP 順序先完成單指、固定按鈕與 Pi 5 GPIO17 LED 實測，Servo 動作待實物角度與供電驗證後再啟用。

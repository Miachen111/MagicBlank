# 技術決策

| ID | 決定 | 原因 | 狀態 |
| --- | --- | --- | --- |
| D001 | 筆電視覺、Pi IoT | 先降低運算與整合風險 | 預設，待相機介面確認 |
| D002 | 單指與三個固定按鈕 | 三週範圍控制 | 採用 |
| D003 | A 輸出觸控、B 映射動作 | 讓兩人可獨立開發 | 採用 |
| D004 | Day 7 決定是否改用捏合 | 保留可展示成果並如實說明 | 待驗證 |
| D005 | 相機 SDK、GPIO 套件、前端框架不預選 | 型號與環境未確認 | 待確認 |
| D006 | 本機模擬 LED 命令／回報草案 d1 | 區分映射、執行與回報，讓 B 可先準備整合 | 提案，待 A／B 審查；已有本機模擬原型 |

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

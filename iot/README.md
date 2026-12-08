# IoT 與 Node-RED｜B

目前有 `simulation.mjs`，供離線控制台練習模擬事件驗證、session／seq 去重、按壓生命週期與按鈕映射。只接受模擬來源，只有 LED 開／關白名單動作；沒有傳輸或 GPIO 功能。操作與測試方式見 [控制台說明](../dashboard/README.md)。

另有 [Windows 本機 MQTT／Node-RED 練習環境](local/README.md)，已驗證獨立 MQTT 收發、`flows.json` 的事件觀察，以及 `mapping.flows.json` 的本機模擬事件檢查、去重與按鈕映射。正式 session 握手、控制台與實際設備的整合仍待完成；未做硬體實測。

接收觸控、去重與有效性檢查 → 根據 shared/buttons.json 映射 → 發送設備命令 → 實際執行端回報狀態。只有 touch_down 觸發；不因 hover、重複封包、無效追蹤或重播事件重複操作。

Node-RED 流程匯出為 flows.json 再納入 Git，排除 flows_cred.json、密碼與私人設定。整合前先備份現有流程。Pi 型號、系統與 Servo 規格未定，不預填 GPIO 或控制套件。

LED 可先實作明確的 on／off 指令，降低重送造成 toggle 反轉的問題。Servo 動作範圍、電源及位置／連續旋轉型須確認後才能實作。

本機 LED 命令／回報已整理為 [設備介面草案](../shared/PROTOCOL.md) 與 [人工範例](../shared/device-messages.draft.example.json)，正式三步 Session 握手整理為 [握手草案範例](../shared/session-handshake.draft.example.json)（B 已採用，待 A 確認對齊）。`local/mock-device.mjs`、`device.flows.json` 與 `dashboard.flows.json` 負責本機 `ghosttouch/test/*` 模擬串接與網頁 WebSocket 橋接；`v1.flows.json`、`local/v1-session.mjs`、`local/v1-device.mjs`（Pi 5 `desk-01` LED 含 `gpiod` 轉接層）、`local/v1-light-device.mjs`（Pi 4 `light-01` MG996R 骨架）與 `pi/` 跨機 Mosquitto 範本已備妥正式 `ghosttouch/v1/*` 雙機路徑。操作與交接步驟見 [本機練習說明](local/README.md) 與 [交接手冊](../docs/HANDOVER.md)。

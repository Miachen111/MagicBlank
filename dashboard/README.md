# 網頁控制台｜B

目前有不需第三方套件的 HTML／CSS／JavaScript 控制台（觸控事件 v2）。讀取 `shared/buttons.json`（`schema_version=2`），上方顯示左眼正規化游標預覽區（僅供畫游標，不作為按鍵命中依據），下方顯示 `left` 與 `right` 兩個按鍵卡片、白名單功能設定、按壓／長按進度、連線與模擬設備狀態。預設為「離線模擬」模式，另可切換為「本機 Node-RED 橋接」模式（透過 Node-RED 內建 WebSocket `/ws/magicblank` 串接本機 MQTT 與模擬 LED 執行端）。

## 啟動（Windows／PowerShell）

從專案根目錄執行，不需安裝 vision 依賴：

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

瀏覽器開啟 <http://127.0.0.1:8000/dashboard/>。伺服器終端機須保持開啟；結束時按 `Ctrl+C`。如 8000 已被使用，選另一個可用埠，網址同步修改。不要直接雙擊 HTML：頁面需要透過 HTTP 讀取共用 JSON。此開發伺服器僅綁本機，不作部署用途。

## 逐步驗收（離線模擬）

1. 移入「左眼游標預覽區」，游標與座標應跟隨滑鼠，但下方左右鍵卡片**不會**因游標位置自動高亮。
2. 按住「左鍵 (`left`)」（預設 `light_toggle`），看到左鍵高亮、顯示 `press_id` 與「已偵測按下」；稍後出現 `mock-*` 模擬回報，表示已送出一次 `light-01` 按壓開關命令（不保存燈狀態）。
3. 短按「右鍵 (`right`)」（預設 `music_control`）未滿 `long_press_ms`（預設 3000 ms）即放開：`touch_down` 時不動作，`touch_up` 時切換模擬音樂播放／暫停。
4. 按住「右鍵 (`right`)」滿 `long_press_ms` 不放：長按進度條走滿後**立刻**切下一首，放開時**不再**切換播放／暫停。
5. 按住右鍵未滿門檻時點「模擬追蹤遺失」（或切換視窗），應取消按壓與長按計時且不執行任何動作。
6. 調整左／右鍵的功能下拉選單（僅允許白名單 `light_toggle`、`music_control`），確認設定立即生效。
7. 點「暫停模擬連線」，清除按壓與待回報，顯示 offline；恢復時建立新 session，不重播舊事件。
8. 點「播放共用範例」，依序播放 `shared/events.example.json` 的 5 筆 v2 範例（左鍵 `touch_down`/`touch_up` 送出一次按壓，右鍵 `touch_down` 後接帶同 `press_id` 的 `tracking_lost` 被取消）。播放時滑鼠輸入停用，可隨時暫停模擬連線。

「觸控事件」與「模擬設備回報」分開顯示。350 ms 的模擬回報等待與 650 ms 的播放間隔僅為觀察流程，不是實測延遲或接觸門檻。

## 本機 Node-RED 橋接驗收（選用）

完成 [本機 MQTT／Node-RED 練習](../iot/local/README.md) 的「第四小步」（Broker 運作、重啟 Node-RED 並匯入 `iot/dashboard.flows.json`、以 `--follow-simulated-sessions` 啟動 `mock-device`）後，在上方網頁點「連接本機 Node-RED」即可進入橋接模式（預設連線 `ws://127.0.0.1:1880/ws/magicblank`；若 `NODE_RED_PORT` 非 1880，可在網址加上 `?wsPort=<埠號>`，僅接受本機 loopback）：

1. 確認狀態顯示「WebSocket 已連線 · Node-RED MQTT 已連線」。
2. 按住「左鍵 (`left`)」送出 v2 `touch_down`，應先看到「等待模擬回報」，收到本機 d1 模擬 LED 執行端回報後顯示「模擬 LED 已開」；放開後再按一次切換為「模擬 LED 已關」。
3. 按住「右鍵 (`right`)」測試短按放開（播放／暫停）與滿 `long_press_ms` 長按（Node-RED `sweep()` 立刻廣播切下一首）。
4. 點「播放共用範例」，經本機 Node-RED／MQTT／模擬執行端跑完 5 筆 v2 事件。
5. 點「重設新一輪模擬」後，於終端機執行 `npm.cmd --prefix iot/local run publish-events`，觀察網頁即時同步游標、`zone` 高亮與模擬回報。
6. 停止模擬執行端後再按左鍵，約 2 秒後應顯示「回報逾時，設備狀態未知」，狀態回到未知（不假造設備 `failed` 回報）。
7. 隨時可點「切回離線模擬」關閉 WebSocket 並回到離線模式。

## 程式分工與限制

- `index.html`：頁面結構；`styles.css`：外觀；`app.mjs`：左眼游標預覽、雙鍵 `zone` 模擬、白名單設定、範例播放與本機 WebSocket 橋接切換。
- `bridge-state.mjs`：本機橋接模式下的控制台判定（pending、身分核對、2000 ms 逾時、拒絕遲到／歷史回報覆寫）。
- `../iot/simulation.mjs`：v2 觸控事件驗證、按鈕設定白名單驗證、session／seq／`press_id` 序列檢查、`light_toggle` 與 `music_control` 長短按狀態機。
- 滑鼠模擬產生 `schema_version=2`、`mode=pinch`、`height_px=null` 的模擬事件，並依規則產生 `zone` 與遞增 `press_id`；共用範例保留 `surface_touch` 與模擬 `height_px`。離線模式播放時時間戳仍是預錄範例；橋接模式播放時會更新為本機當前 `timestamp_ms`。
- 離線模式的 command／state 是瀏覽器內部模擬；橋接模式使用待審查之設備草案 d1（`source=simulated`、`observation=simulation`），限本機 `127.0.0.1`，Node-RED 並限制 WebSocket `Origin` 僅允許 loopback。
- **未做硬體實測，未接 GPIO、真實相機、實體 MG996R 或 mp3 播放器。** 離線或本機橋接成功不代表接觸辨識、跨機防重播或實體設備操作成功。

有 Node.js 時可從根目錄執行關鍵邏輯測試（瀏覽頁面不需要 Node.js）：

```powershell
node --test iot/simulation.test.mjs dashboard/bridge-state.test.mjs
```

# 網頁控制台｜B

目前有不需第三方套件的 HTML／CSS／JavaScript 控制台。讀取 `shared/buttons.json`，顯示三個固定區域、游標、hover／pressed／lost、連線與模擬 LED 狀態；Servo 區維持停用。預設為「離線模擬」模式，另可切換為「本機 Node-RED 橋接」模式（透過 Node-RED 內建 WebSocket `/ws/magicblank` 串接本機 MQTT 與模擬 LED 執行端）。

## 啟動（Windows／PowerShell）

從專案根目錄執行，不需安裝 vision 依賴：

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

瀏覽器開啟 <http://127.0.0.1:8000/dashboard/>。伺服器終端機須保持開啟；結束時按 `Ctrl+C`。如 8000 已被使用，選另一個可用埠，網址同步修改。不要直接雙擊 HTML：頁面需要透過 HTTP 讀取共用 JSON。此開發伺服器僅綁本機，不作部署用途。

## 逐步驗收

1. 移入操作區，游標與座標應跟隨滑鼠。
2. 在「LED 開」按住左鍵，看到 pressed 與「已偵測按下」；稍後出現對應 `mock-*` 模擬回報，模擬 LED 亮起。
3. 按住移到「LED 關」，不應產生第二個 command；放開後重新按「LED 關」，才產生關閉命令。
4. 在區域外或停用 Servo 區按下，不應產生命令。
5. 按住時移出操作區或切換視窗，清除游標與 pressed；保持左鍵按住返回不應觸發，須放開後重新按下。
6. 點「暫停模擬連線」，清除按壓與待回報，顯示 offline；恢復時建立新 session，不重播事件，設備狀態先顯示未知。
7. 點「播放共用範例」，依序看到 hover、touch_down、touch_up、tracking_lost；僅產生一次 LED 開命令。播放時滑鼠輸入停用，可隨時暫停模擬連線。

「觸控事件」與「模擬設備回報」分開顯示。350 ms 的模擬回報等待與 650 ms 的播放間隔僅為觀察流程，不是實測延遲或接觸門檻。

## 本機 Node-RED 橋接驗收（選用）

完成 [本機 MQTT／Node-RED 練習](../iot/local/README.md) 的「第四小步」（Broker 運作、重啟 Node-RED 並匯入 `iot/dashboard.flows.json`、以 `--follow-simulated-sessions` 啟動 `mock-device`）後，在上方網頁點「連接本機 Node-RED」即可進入橋接模式（預設連線 `ws://127.0.0.1:1880/ws/magicblank`；若 `NODE_RED_PORT` 非 1880，可在網址加上 `?wsPort=<埠號>`，僅接受本機 loopback）：

1. 確認狀態顯示「WebSocket 已連線 · Node-RED MQTT 已連線」。
2. 在「LED 開」按下左鍵，應先看到「等待模擬回報」，收到模擬執行端回報後亮起並顯示「模擬 LED 已開」；改按「LED 關」應顯示「模擬 LED 已關」。
3. 在停用的 Servo 區按下，不應送出命令。
4. 點「播放共用範例」，經本機 Node-RED／MQTT／模擬執行端跑完四筆事件並更新 LED。
5. 點「重設新一輪模擬」後，於終端機執行 `npm.cmd --prefix iot/local run publish-events`，觀察網頁即時同步游標、按壓與模擬 LED 狀態。
6. 停止模擬執行端後再按「LED 開」，約 2 秒後應顯示「回報逾時，設備狀態未知」，LED 回到未知狀態（不假造設備 `failed` 回報）。
7. 隨時可點「切回離線模擬」關閉 WebSocket 並回到離線模式。

## 程式分工與限制

- `index.html`：頁面結構；`styles.css`：外觀；`app.mjs`：滑鼠事件、範例播放、狀態顯示與本機 WebSocket 橋接切換。
- `bridge-state.mjs`：本機橋接模式下的控制台判定（pending、身分核對、2000 ms 逾時、拒絕遲到／歷史回報覆寫）。
- `../iot/simulation.mjs`：模擬事件檢查、session／seq、單次按壓與按鈕映射；只接受 `source=simulated`。
- 滑鼠產生 `mode=pinch`、`distance_mm=null` 的模擬事件；共用範例保留原本的 `surface_touch` 與假資料。離線模式播放時時間戳仍是預錄範例；橋接模式播放時會更新為本機當前 `timestamp_ms`。
- 離線模式的 command／state 是瀏覽器內部模擬；橋接模式使用待審查之設備草案 d1（`source=simulated`、`observation=simulation`），限本機 `127.0.0.1`，Node-RED 並限制 WebSocket `Origin` 僅允許 loopback。
- **未做硬體實測，未接 GPIO、真實相機或正式跨機 session 握手。** 離線或本機橋接成功不代表接觸辨識、跨機防重播或實體設備操作成功。

有 Node.js 時可從根目錄執行關鍵邏輯測試（瀏覽頁面不需要 Node.js）：

```powershell
node --test iot/simulation.test.mjs dashboard/bridge-state.test.mjs
```

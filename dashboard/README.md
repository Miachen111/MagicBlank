# 網頁控制台｜B

目前有不需第三方套件的離線 HTML／CSS／JavaScript 控制台。讀取 `shared/buttons.json`，顯示三個固定區域、游標、hover／pressed／lost、模擬連線與模擬 LED 狀態；Servo 區維持停用。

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

## 程式分工與限制

- `index.html`：頁面結構；`styles.css`：外觀；`app.mjs`：滑鼠事件、範例播放與狀態顯示。
- `../iot/simulation.mjs`：模擬事件檢查、session／seq、單次按壓與按鈕映射；只接受 `source=simulated`。
- 滑鼠產生 `mode=pinch`、`distance_mm=null` 的模擬事件；共用範例保留原本的 `surface_touch` 與假資料。播放時只替換 session 與 seq，時間戳仍是預錄範例。
- command／state 是瀏覽器內部模擬，未定義正式設備介面；重新整理就重設。連線切換也是本機情境模擬，沒有檢查 HTTP 伺服器或 MQTT 是否在線。
- **未做硬體實測，未接 MQTT、Node-RED、GPIO 或真實相機。** 離線成功不代表接觸辨識、MQTT 重送／過期拒收或設備整合成功。

下一階段再共同確定 command／state 與 session 握手契約，並選定 Node-RED WebSocket 橋接或 MQTT over WebSocket；瀏覽器不能直接連 MQTT TCP。

有 Node.js 時可從根目錄執行關鍵邏輯測試（瀏覽頁面不需要 Node.js）：

```powershell
node --test iot/simulation.test.mjs
```

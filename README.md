# MagicBlank

Touch the Invisible.

### 啟動（全部在筆電上打：每一塊開一個新的終端機視窗，整塊複製貼上）

下面五塊都是 **在：筆電**。每塊開頭就是 `ssh`，會自己連到對的 Pi 去執行，不用先 SSH 進去。執行時會先問那台 Pi 的登入密碼。

Node-RED、desk-01、視覺、music-01 會一直佔著視窗，**不要關掉**，也不要在同一個視窗貼下一塊。light-01（視窗 4）例外：它在 Pi 4 背景執行，貼完印出 log 就會自己回到提示字元，那個視窗可以關。

**視窗 1：Pi 5 確認 Mosquitto，啟動 Node-RED**　在：筆電
```bash
ssh -t magic@magicblank.local 'echo "Pi 5 IP: $(hostname -I)"; systemctl is-active mosquitto && sh ~/workspace/MagicBlank/data/start-node-red.sh'
```
第一行會印出 `Pi 5 IP: 172.20.10.x …`，**把第一個 IP 記下來**，視窗 3 開網頁要用。接著印出 `active`，接著看到 `Started flows` 和 `Connected to broker` 才算好。如果印出的不是 `active`，就不會啟動 Node-RED，請 **在：Pi 5** 執行 `sudo systemctl start mosquitto`，再重貼視窗 1。流程已經存在 `data/node-red-local`，不用重新匯入。

**視窗 2：Pi 5 desk-01 LED**　在：筆電（等視窗 1 好了再貼）
```bash
ssh -t magic@magicblank.local 'sh ~/workspace/MagicBlank/data/start-desk-01.sh'
```
看到 `READY … driver=gpio_commanded`。

**視窗 3：Pi 5 視覺**　在：筆電
```bash
ssh -t magic@magicblank.local 'cd ~/workspace/MagicBlank && .venv/bin/python -m vision.button_preview --web 8081 --mqtt'
```
接著用筆電的瀏覽器開這兩個網址，`<Pi5的IP>` 換成視窗 1 第一行印出的 IP（手機也行，要連同一個熱點）：
- `http://<Pi5的IP>:8081/`：**預覽頁**。雙目畫面加按鈕框，看追蹤和狀態（灰／黃／綠），布置與除錯用。
- `http://<Pi5的IP>:8081/demo`：**展示頁**。上台投影給大家看的頁面，從預覽頁右上角「展示頁 →」也能進去。

**用 IP，不要用 `magicblank.local`**：12/14 實測時，Windows 把 `magicblank.local` 解析成 IPv6 位址，但這個網頁只接受 IPv4 連線，所以打不開；改用 IP 就可以了。SSH 有支援 IPv6，所以 SSH 用 `.local` 沒問題。網址開頭的 `http://` 要自己打，瀏覽器自動改成 `https://` 時會打不開。熱點每次給的 IP 可能不同，所以每次都以視窗 1 印出的 IP 為準。

這兩頁都由這個視窗提供，視窗關掉網頁就會斷。

**視窗 4：Pi 4 light-01（電燈馬達）**　在：筆電
```bash
ssh -t mmm@rpi113403004.local 'cd ~/workspace/MagicBlank && if pgrep -f "[v]1-light-device" >/dev/null; then echo "light-01 已在執行，不重複啟動"; else sh data/start-light-01.sh; sleep 3; fi; tail -n 5 data/logs/light-01.log'
```
最後幾行要有 `READY`，接著出現 `Connection to rpi113403004.local closed.` 是正常的。**12/10 曾因忘了啟動，導致左鍵馬達不動。**

> `start-light-01.sh` 每執行一次就會在背景多開一個 light-01，它本身不會先檢查。這一塊會先檢查，已經在跑就不再啟動。12/14 曾因重複執行，同時跑了 3 個，都在控制同一個 GPIO13。**不要直接重複執行 `start-light-01.sh`。**
>
> 要重開 light-01（例如改了設定），**在：筆電** 貼下面這塊，它會先停掉所有舊的再啟動 1 個，最後列出的程序應該只有一行：
> ```bash
> ssh -t mmm@rpi113403004.local 'pkill -f "[v]1-light-device"; sleep 2; cd ~/workspace/MagicBlank && sh data/start-light-01.sh; sleep 3; pgrep -af "[v]1-light-device"; tail -n 5 data/logs/light-01.log'
> ```
> 樣式要寫成 `[v]1-light-device`。寫成 `v1-light-device` 會比對到這條 SSH 指令自己，把連線砍掉。

**視窗 5：Pi 4 music-01（音響）**　在：筆電
```bash
ssh -t mmm@rpi113403004.local 'sh ~/workspace/MagicBlank/data/start-music-01.sh'
```
看到 `READY`。

> 視窗 1、2、3、5 被關掉或 SSH 斷線時，那個程式也會跟著停。重貼同一塊即可，但不要在 demo 途中重開視窗 1 或視窗 3（見「上台時注意」）。


---

## 專案目錄與文件

| 路徑 | 用途 |
| --- | --- |
| [vision/](vision/README.md) | A：雙目影像擷取、手部追蹤、視差碰桌判斷與校正工具（依賴分流見 [vision/DEPENDENCIES.md](vision/DEPENDENCIES.md)） |
| [dashboard/](dashboard/README.md) | B：觸控 v2 網頁控制台（左眼游標預覽、雙鍵 `zone` 模擬、白名單設定與本機 Node-RED 橋接） |
| [iot/](iot/README.md) | B：v2 事件驗證與按鈕映射、本機 MQTT／Node-RED 練習、s1 握手與雙 Pi 執行端骨架 |
| [shared/PROTOCOL.md](shared/PROTOCOL.md) | 跨模組介面依據：觸控事件 v2、按鈕白名單，以及 s1 握手／d1 設備草案 |
| `tools/` | 離線協定檢查（`check_contract.py`）、事件模擬（`simulate_touch.py`）與相機／校正輔助程式 |
| `test_webcam.py`、`test_pinch.py` | Windows 單相機食指與捏合測試入口 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | 已定案設計決定（D1–D13）、依據與限制 |
| [docs/DEMO_CHECKLIST.md](docs/DEMO_CHECKLIST.md) | 展示前一天檢查、現場 15 分鐘布置與故障排除清單 |
| [docs/HANDOVER.md](docs/HANDOVER.md) | A／B 對接、雙 Pi 部署與實機上線交接手冊 |
| [docs/HARDWARE.md](docs/HARDWARE.md) | 雙 Pi 硬體分工、MG996R 規格與腳位確認表 |
| [docs/TERMINAL_CHEATSHEET.md](docs/TERMINAL_CHEATSHEET.md) | Windows 本機終端機用途、重啟 Node-RED 與常用指令速查表 |
| [docs/TESTING.md](docs/TESTING.md) | 既有硬體實測結果與量測紀錄模板 |
| `data/`、`models/` | 本機影像、校正資料與模型（不提交 Git） |


---

## 環境準備（Windows／PowerShell）

### 1. 建立與啟用 Python 虛擬環境

先確認已安裝 Python；若要使用視覺工具，須確認版本與套件相容。首次建立環境時執行：

```powershell
python --version
python -m venv .venv
```

每次開新終端機時啟用既有環境，並確認使用的 Python 路徑位於專案 `.venv`：

```powershell
.\.venv\Scripts\Activate.ps1
python -c "import sys; print(sys.executable)"
```

VS Code 請使用 `Python: Select Interpreter` 選取同一環境。若 PowerShell 阻擋啟用腳本，可直接用 `.\.venv\Scripts\python.exe` 取代下方 `python`，不必更改系統執行原則。

> **提示**：切換 Git 分支不需要重建 `.venv`，同一工作目錄共用本機環境；依賴有變更時再更新套件，結束時可用 `deactivate` 離開環境。

### 2. 安裝需要的套件

只改文件或執行離線協定檢查可跳過此步。

- **Windows 食指追蹤與捏合測試**：
  ```powershell
  python -m pip install -r requirements-vision.txt
  ```
- **離線雙目校正**（請使用另一個獨立環境）：
  ```powershell
  python -m pip install -r requirements-calibration.txt
  ```

> 兩份清單選用不同的 OpenCV 發行包，**請勿在同一環境混裝**。清單目前未鎖版，安裝後請記錄實際 Python、平台與套件版本。Pi 的系統環境與 Picamera2／libcamera 準備流程見 [vision/README.md](vision/README.md) 與 [vision/DEPENDENCIES.md](vision/DEPENDENCIES.md)。

### 3. 準備手部追蹤模型

僅食指追蹤與捏合測試需要 `hand_landmarker.task`；離線事件模擬與雙目校正不需要。取得方式見 [vision/README.md](vision/README.md)。執行根目錄測試時，將模型置於 `test_webcam.py`、`test_pinch.py` 同目錄（或以 `--model` 指定路徑）；模型不隨程式自動下載，也不提交 Git。


# MagicBlank

Touch the Invisible.

MagicBlank 是兩人、三週的課程原型，目標是以相機追蹤手指，將桌面上的固定區域作為虛擬按鈕，再由 IoT 層映射為設備操作。專案內的 GhostTouch 名稱用於既有協定與 MQTT topic。

> **目前狀態**：已完成 Pi 5 ↔ Pi 4 全流程實機整合與錄影實測（相機雙目視差左右鍵碰桌 → MQTT s1 握手＋觸控 v2 → Node-RED → Pi 5 GPIO17 按下指示燈、Pi 4 MG996R 電燈開關與 Pi 4 `mpv` 音響播音樂；詳見 [測試與量測紀錄](docs/TESTING.md) 與 [設計決定紀錄](docs/DECISIONS.md)）。亦備妥離線協定檢查與模擬工具、[雙鍵網頁控制台](dashboard/README.md)、[本機 MQTT／Node-RED 練習環境](iot/local/README.md) 與 [上台前檢查清單](docs/DEMO_CHECKLIST.md)。公制深度校正、擺臂固定機構與共用網路強密碼不在本次原型範圍內。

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

## 第一次使用：依任務選擇入口

| 想做的事情 | 準備與入口 |
| --- | --- |
| 了解事件格式或改文件 | 不需第三方套件；閱讀 [shared/PROTOCOL.md](shared/PROTOCOL.md) |
| 不接相機，先跑離線檢查與模擬 | 準備 Python／Node.js 後，執行下方「離線檢查與模擬」 |
| 跑本機 MQTT／Node-RED／網頁控制台 | 參考 [終端機速查表](docs/TERMINAL_CHEATSHEET.md) 與 [本機練習指南](iot/local/README.md) |
| 用 Windows 相機看食指或測捏合 | 建立虛擬環境 → 安裝 `requirements-vision.txt` → 準備模型 → 執行測試程式 |
| 在 Windows 做離線雙目校正 | 使用獨立環境安裝 `requirements-calibration.txt`，依 [雙目校正指南](docs/STEREO_CALIBRATION.md) 操作 |
| 在 Pi 擷取雙目影像 | 先讀 [相機設定](docs/CAMERA_SETUP.md) 與 [依賴分流](vision/DEPENDENCIES.md)，確認系統、接線與左右相機身分 |
| 在 Pi 測指尖高度與雙鍵碰桌 | 準備桌面視差檔與按鈕設定後，依 [視覺模組說明](vision/README.md) 執行 |

以下 PowerShell 指令皆從專案根目錄執行。若要修改檔案，先依下一節建立分支；只執行現有工具可直接準備環境。

---

## 開發前：建立工作分支

先確認目前分支與修改。若有未提交工作，先確認歸屬並保存，再切換分支或更新 `main`：

```powershell
git status
git branch --show-current
```

工作目錄乾淨時，從更新後的 `main` 建立分支（以下以整理文件為例）：

```powershell
git switch main
git pull --ff-only origin main
git switch -c docs/development-setup
```

若已在正確起點，只需 `git switch -c <分支名稱>`；既有分支可用 `git switch <分支名稱>` 切回。`--ff-only` 若失敗，先確認本機與遠端差異，不強制覆蓋或重設歷史。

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

---

## 執行與檢查

### 離線檢查與模擬（不開相機、不需硬體）

```powershell
# 1. Python 協定與草案檢查（通過時印出三行 PASS）
python tools/check_contract.py
python tools/simulate_touch.py
python -m unittest discover -s tools -p "test_*.py" -v

# 2. Node.js IoT 與控制台邏輯測試（需 Node.js >= 22.9）
node --test iot/simulation.test.mjs iot/local/mapping.test.mjs iot/local/command-tracker.test.mjs iot/local/dashboard-bridge.test.mjs iot/local/mock-device.test.mjs iot/local/v1-session.test.mjs dashboard/bridge-state.test.mjs dashboard/demo-logic.test.mjs
```

`simulate_touch.py` 會輸出四筆 `schema_version=2`、`source=simulated` 的模擬 JSON 事件（`hover`、`touch_down`、`touch_up`、`tracking_lost`），不連接 MQTT 或操作 GPIO。

### Windows 食指追蹤與捏合

安裝視覺依賴並放好模型後，先做不開攝影機的環境檢查：

```powershell
python test_webcam.py --check
```

要觀察真實畫面時，以下兩個程式擇一執行：

```powershell
# 顯示食指尖；視窗按 q、Q 或 Esc 結束
python test_webcam.py

# 測試捏合；視窗按小寫 q 結束
python test_pinch.py
```

相機權限、編號與人工驗證步驟見 [Windows 測試指南](docs/WEBCAM_TEST.md)。

### Pi 雙目擷取與校正

依 [相機設定](docs/CAMERA_SETUP.md) → [雙目校正指南](docs/STEREO_CALIBRATION.md) → [視覺模組說明](vision/README.md) 順序準備。現有雙目視差工具使用像素高度差，不代表已完成公制毫米深度校正或實體設備整合。

---

## 完成修改：驗證與提交

開始修改前請閱讀 [AGENTS.md](AGENTS.md)、相關模組 README、[事件協定](shared/PROTOCOL.md) 與 [交接手冊](docs/HANDOVER.md)。修改 `shared`、`tools`、`iot` 或 `dashboard` 時，請執行上方對應的離線檢查與單元測試。

提交前檢查差異，只加入本次任務相關檔案：

```powershell
git diff --check
git status
git add <本次修改的檔案>
git diff --cached
git commit -m "docs: 說明本次改動"
```

推送後開 PR，說明改動、驗證結果與限制，交由另一位組員審查（AI 產出的修改同樣需經審查）。不直接合併或推送 `main`；不提交虛擬環境、模型、影像、密碼或憑證。

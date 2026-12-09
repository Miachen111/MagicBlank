# 視覺依賴分流（尚未安裝或驗證）

| 工作 | 系統相依 | Python 模組 |
| --- | --- | --- |
| Pi 雙路／校正採集 | Pi OS 原生 imx219、libcamera、Picamera2 | cv2、numpy |
| 離線校正／校直 | 不需相機驅動；視窗需 GUI | cv2、numpy |
| 原有單路食指追蹤 | Pi 來源才需 Picamera2 | cv2、numpy、mediapipe |

本次雙路工具不需要安裝 MediaPipe，也不下載模型。Python 標準庫負責
threading、JSON、雜湊與檔案存取，沒有新增第三方配對或校正框架。
新增 Pi 工具以 Python 3.11 以上語法／例外 API 為撰寫基準；Pi 實際版本
仍待確認，不因 Windows 使用 3.14.6 就要求 Pi 改用同版 Python。

Pi 優先使用 apt 的 `python3-picamera2 python3-opencv python3-numpy
python3-venv`，搭配 `--system-site-packages`；完整人工指令與驅動限制見
[CAMERA_SETUP.md](../docs/CAMERA_SETUP.md)。不要為了 Windows 匯入警告
嘗試硬裝 Pi 系統綁定，也不要混裝多個提供 cv2 的發行包。

Windows 本機已由使用者確認 Python 3.14.6／`C:\Python314\python.exe`。
離線工具依賴可先參考根目錄 `requirements-calibration.txt`；這是候選清單，
未驗證其平台版本組合，不是目前已可執行環境。Pi 若已有 apt OpenCV，
不要再安裝該 pip 清單。

根目錄 `requirements-vision.txt` 保留原有食指追蹤的候選依賴；
它與 `requirements-calibration.txt` 是不同用途的環境選項，**不要在同一
環境同時安裝兩份**。若日後合併需求，先決定唯一 cv2 來源並核對 MediaPipe
相依；不能把未測的套件清單當作可重現環境。

恢復驗證後記錄 Pi OS／架構／Python、Picamera2、libcamera、rpicam、
OpenCV、NumPy 實際成功版本。現在不捏造精確版本，也不執行安裝或查版號。

## 2026-12-01 Pi 5 實測環境

本機 Debian 13 arm64、Python 3.13.5，系統提供 Picamera2 0.3.37 與 NumPy 2.2.4。當時系統 Python 沒有 cv2，以下使用專案虛擬環境安裝單一 OpenCV 發行包。模型與環境都留在本機。

```bash
python -m venv --system-site-packages .venv
.venv/bin/python -m pip install --only-binary=:all: mediapipe==1.2.3 opencv-contrib-python==5.1.0.95
mkdir -p models
curl --fail --location --output models/hand_landmarker.task https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
.venv/bin/python test_pinch.py --pi 0 --model models/hand_landmarker.task --no-window
```

此台 Pi 的 camera 0 為操作者確認的右眼。終端機會印出狀態轉換與捏合事件，Ctrl+C 結束。模型 SHA-256 為 `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`。單眼捏合只做手勢辨識；公制座標需要另外做雙目校正與對應點驗證。

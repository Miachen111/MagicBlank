# 上台前檢查清單

給 A、B 在 demo 當天照著做。教室只有 15 分鐘可以布置（見 [DECISIONS D11](DECISIONS.md)），所以能在家做的都放到「前一天」。帳號密碼一律不寫在這裡，各台機器自己保存。

## 前一天（在家完成）

### 程式版本
- [ ] PR #11（長方形選區）、#12（文件）、#13（按下指示燈）已由兩人審過並合併。如果還沒合併，Pi 5 要切到同時包含 #11 和 #13 的本機測試分支，**不能用 main**，否則按鈕會變回圓形、LED 不會亮。
- [ ] Pi 4 切回 main 並拉到最新（目前停在 feature/pi4-music-player，內容已合併進 main）。
- [ ] 兩台 Pi 跑一次測試：`python tools/check_contract.py`、`node --test iot/simulation.test.mjs iot/local/*.test.mjs`、`.venv/bin/python -m unittest discover -s tests`，全部通過。

### 本機資料（不在 Git 裡，換機或重灌會不見）
- [ ] Pi 5：`data/vision-buttons.json`（現用按鈕位置）、`data/table-disparity.json`（桌面平面）、相機校正檔都在。另外備份一份到隨身碟或筆電。
- [ ] Pi 5：`data/start-node-red.sh`、`data/start-desk-01.sh` 存在（內含 desk01 密碼，權限 700）。現場啟動全靠這兩支，內容見文末「附錄：本機啟動腳本」。
- [ ] Pi 4：`data/music/` 裡有要播的 mp3；`data/start-light-01.sh`、`data/start-music-01.sh` 存在。
- [ ] 在家把下方「啟動」的每一塊實際貼一次，確認都能跑起來。
- [ ] 筆電：`.env` 或環境變數裡有 vision 帳號的 MQTT 設定（如果視覺端在 Pi 5 上跑，就是 Pi 5 的 `.env`）。

### 硬體與電源
- [ ] MG996R 電池盒換新電池或確認電量（4 × AA）；電池與 Pi 4 共地。
- [ ] Pi 5、Pi 4 電源供應器、音響 USB 供電線、3.5 mm 音源線。
- [ ] LED 麵包板接線沒有鬆（GPIO17 串 330Ω，負極接 GND）。
- [ ] 相機 CSI 排線固定好、手臂支架、膠帶（標按鈕位置用）。
- [ ] 手機熱點可用、手機電量充足（兩台 Pi 和筆電都靠它連線）。
- [ ] **備用影片**：2026-12-11 的全流程錄影存在筆電和手機各一份，現場失敗時直接播。

### 預演
- [ ] 完整跑一次「15 分鐘布置」，計時。超過 12 分鐘就要再簡化。

## 現場 15 分鐘布置

| 時間 | 步驟 | 誰 |
|---|---|---|
| 0–3 分 | 開手機熱點 → 插電開 Pi 5、Pi 4、音響 → 架相機手臂、貼按鈕膠帶（左右鍵之間留約 5 cm 空白帶） | A：相機、B：Pi 4 與馬達 |
| 3–6 分 | 筆電 SSH 進 Pi 5 啟動服務（見下方「啟動」視窗 1–3） | A |
| 3–6 分 | SSH 進 Pi 4 啟動 light-01、music-01（「啟動」視窗 4–5）；把馬達擺到電燈開關上 | B |
| 6–9 分 | 開預覽網頁確認按鈕框和膠帶對齊；看狀態從灰變黃再變綠 | A |
| 9–12 分 | 冒煙測試（見下方） | A、B |
| 12–15 分 | 緩衝。出問題時查「出事怎麼辦」 | |

### 啟動（每一塊開一個新的終端機視窗，整塊複製貼上）

Node-RED、desk-01、視覺、music-01 會一直佔著視窗，**不要關掉**，也不要在同一個視窗貼下一塊。每塊第一行是 SSH，會先問那台 Pi 的登入密碼。

Pi 4 的登入名稱、主機名稱與專案路徑還沒確認，下面先寫成 `<Pi4使用者>@<Pi4主機>`、`<Pi4專案路徑>`，**前一天要換成實際值**，之後就不用再改。

**視窗 1：Pi 5 確認 Mosquitto，啟動 Node-RED**
```bash
ssh -t magic@magicblank.local 'systemctl is-active mosquitto && sh ~/workspace/MagicBlank/data/start-node-red.sh'
```
先印出 `active`，接著看到 `Started flows` 和 `Connected to broker` 才算好。如果印出的不是 `active`，就不會啟動 Node-RED，請先在 Pi 5 上執行 `sudo systemctl start mosquitto`。流程已經存在 `data/node-red-local`，不用重新匯入。

**視窗 2：Pi 5 desk-01 LED**（等視窗 1 好了再貼）
```bash
ssh -t magic@magicblank.local 'sh ~/workspace/MagicBlank/data/start-desk-01.sh'
```
看到 `READY … driver=gpio_commanded`。

**視窗 3：Pi 5 視覺**
```bash
ssh -t magic@magicblank.local 'cd ~/workspace/MagicBlank && .venv/bin/python -m vision.button_preview --web 8081 --mqtt'
```
接著在筆電瀏覽器開 `http://magicblank.local:8081/`。`.local` 連不到時，在 Pi 5 執行 `hostname -I` 查 IP，改用 `http://<IP>:8081/`。

**視窗 4：Pi 4 light-01（電燈馬達）**
```bash
ssh -t <Pi4使用者>@<Pi4主機> 'cd <Pi4專案路徑> && sh data/start-light-01.sh && tail -n 5 data/logs/light-01.log'
```
最後幾行要有 `READY`。**12/10 曾因忘了啟動，導致左鍵馬達不動。**

**視窗 5：Pi 4 music-01（音響）**
```bash
ssh -t <Pi4使用者>@<Pi4主機> 'sh <Pi4專案路徑>/data/start-music-01.sh'
```
看到 `READY`。

> 視窗被關掉、SSH 斷線，那個程式也會跟著停。重貼同一塊即可，但不要在 demo 途中重開視窗 1 或視窗 3（見「上台時注意」）。

### 冒煙測試（3 分鐘內）
- [ ] 左鍵按 1 下：LED 亮熄、馬達推一次、電燈切換。
- [ ] 右鍵短按 1 下：LED 亮熄、音樂開始播；再按一下暫停。
- [ ] 手指壓在中間空白帶 1 下：什麼都不能發生。
- [ ] 預覽網頁上手指追蹤穩定，沒有一直跳「遺失」。

## 上台時注意

- 按鍵要按在膠帶範圍內，**不要壓太中間**；按下後停一下再抬起（按壓確認時間 50 ms）。
- 左鍵：LED 立刻亮，但馬達要約 1 秒多才真正壓到開關（先在原位穩定 1 秒才壓下），講解時先說「馬達會稍晚動」。要縮短可在 `start-light-01.sh` 調小 `GHOSTTOUCH_SERVO_SETTLE_MS`，**必須事先實測**，不要在現場改。
- 右鍵：短按（3 秒內放開）播放／暫停；按住 3 秒切下一首，按住期間 LED 一直亮。
- 手移出鏡頭會取消按壓，LED 熄，不會多觸發。
- 不要在 demo 中途重開 button_preview 或 Node-RED；重開後要重新握手，第一下可能沒反應。

## 出事怎麼辦

| 現象 | 先檢查 | 處理 |
|---|---|---|
| 預覽狀態一直灰或「遺失」 | 光線、手是否在兩個鏡頭都看得到 | 調整手的角度或補光；不要重新教按鈕位置 |
| 按了停在黃色不變綠 | 手指有沒有真的貼桌 | 按穩一點、停久一點 |
| 綠了但 LED 不亮 | desk-01 是否還在跑 | 重開 desk-01（重貼「啟動」視窗 2） |
| LED 亮但馬達不動 | Pi 4 light-01 是否在跑、電池 | 重貼「啟動」視窗 4；看 `data/logs/light-01.log` |
| 右鍵沒音樂 | music-01 是否在跑、音響電源與音量 | 重貼「啟動」視窗 5 |
| 全部沒反應 | 熱點是否斷、Node-RED 是否在跑 | 重開熱點後等 Pi 重連；重開 Node-RED 後重開 button_preview |
| 5 分鐘內修不好 | — | **直接播備用影片**，口頭講解流程 |

## 結束收拾
- [ ] 先拔馬達電池，再關 Pi 4。
- [ ] 停 desk-01 前 LED 應為熄。
- [ ] 撕掉膠帶，教室恢復原狀。

## 附錄：本機啟動腳本（放在各台 `data/`，不進 Git）

腳本內含 MQTT 密碼，所以放在不進 Git 的 `data/`，並設成只有自己可讀：`chmod 700 data/start-*.sh`。下面的密碼都寫成占位字，建立時換成實際值。

**Pi 5 `data/start-node-red.sh`**
```sh
#!/bin/sh
cd "$(dirname "$0")/../iot/local" || exit 1
mkdir -p ../../data/logs
PATH="$HOME/.local/node22/bin:$PATH"
export PATH
npm run node-red 2>&1 | tee -a ../../data/logs/node-red.log
```

**Pi 5 `data/start-desk-01.sh`**
```sh
#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
mkdir -p data/logs
export MQTT_HOST=127.0.0.1
export MQTT_USERNAME=desk01
export MQTT_PASSWORD='<desk01 密碼>'
export GHOSTTOUCH_LED_DRIVER=gpio
export GHOSTTOUCH_GPIO_CHIP=gpiochip0
export GHOSTTOUCH_LED_GPIO_PIN=17
export GHOSTTOUCH_GPIOD_API=v2
node iot/local/v1-device.mjs 2>&1 | tee -a data/logs/desk-01.log
```

**Pi 4 `data/start-music-01.sh`**（參數與 [HANDOVER 步驟 D-5](HANDOVER.md) 相同）
```sh
#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
mkdir -p data/logs
export MQTT_HOST=magicblank.local
export MQTT_USERNAME=music01
export MQTT_PASSWORD='<music01 密碼>'
export GHOSTTOUCH_MUSIC_DEVICE_ID=music-01
export GHOSTTOUCH_MUSIC_DRIVER=mpv
export GHOSTTOUCH_MUSIC_DIR=data/music
export GHOSTTOUCH_AUDIO_DEVICE=alsa/plughw:CARD=Headphones
export GHOSTTOUCH_MUSIC_VOLUME=80
node iot/local/v1-music-device.mjs 2>&1 | tee -a data/logs/music-01.log
```

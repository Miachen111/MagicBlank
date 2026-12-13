# 上台前檢查清單

給 A、B 在 demo 當天照著做。教室只有 15 分鐘可以布置（見 [DECISIONS D11](DECISIONS.md)），所以能在家做的都放到「前一天」。帳號密碼一律不寫在這裡，各台機器自己保存。

## 指令在哪裡打

每個指令塊上方都標了「**在：…**」，只有三種地方：

| 標示 | 意思 | 怎麼到那裡 | 提示字元長這樣 |
|---|---|---|---|
| **在：筆電** | 筆電自己的終端機：Windows 按開始鍵搜尋「PowerShell」打開。**不是 VS Code 的終端機**，VS Code 遠端連進 Pi 5 時，它的終端機其實是 Pi 5 | 直接開 | `PS C:\Users\…>` |
| **在：Pi 5** | Pi 5 的終端機 | 在筆電執行 `ssh magic@magicblank.local`，或直接用 Pi 5 的螢幕鍵盤 | `magic@magicblank:~ $` |
| **在：Pi 4** | Pi 4 的終端機 | 在筆電執行 `ssh mmm@rpi113403004.local`，或直接用 Pi 4 的螢幕鍵盤 | `mmm@rpi113403004:~ $` |

貼之前先看一眼提示字元，確認自己在對的機器上。12/14 已確認 Windows 筆電可以用 `magicblank.local`、`rpi113403004.local` 這兩個名字 SSH 連到兩台 Pi；連 Pi 4 要用 `mmm` 帳號的密碼，事前跟 B 確認。筆電第一次 SSH 到某台 Pi 時會問 `Are you sure you want to continue connecting`，輸入 `yes`。這一步要在家先做完，現場才不會卡住。

## 前一天（在家完成）

### 程式版本
- [ ] PR #11（長方形選區）、#12（文件）、#13（按下指示燈）已由兩人審過並合併。如果還沒合併，Pi 5 要切到同時包含 #11 和 #13 的本機測試分支，**不能用 main**，否則按鈕會變回圓形、LED 不會亮。
- [ ] Pi 4 切回 main 並拉到最新（目前停在 feature/pi4-music-player，內容已合併進 main）。
- [ ] 兩台 Pi 各跑一次測試，全部通過。**在：Pi 5**，再 **在：Pi 4** 各貼一次：
  ```bash
  cd ~/workspace/MagicBlank && python tools/check_contract.py && node --test iot/simulation.test.mjs iot/local/*.test.mjs && .venv/bin/python -m unittest discover -s tests
  ```

### 本機資料（不在 Git 裡，換機或重灌會不見）
- [ ] Pi 5：`data/vision-buttons.json`（現用按鈕位置）、`data/table-disparity.json`（桌面平面）、相機校正檔都在。另外備份一份到隨身碟或筆電。
- [ ] Pi 5：`data/start-node-red.sh`、`data/start-desk-01.sh` 存在（內含 desk01 密碼，權限 700）。現場啟動全靠這兩支；不見了就照文末「附錄：建立本機啟動腳本」重建。
- [ ] Pi 4：`data/music/` 裡有要播的 mp3；`data/start-light-01.sh`、`data/start-music-01.sh` 存在（music 腳本照附錄建立）。
- [ ] 在家**從筆電**把下方「啟動」的每一塊實際貼一次，確認都能跑起來。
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
| 6–9 分 | 開預覽頁確認按鈕框和膠帶對齊；看狀態從灰變黃再變綠；投影機開展示頁 `/demo` | A |
| 9–12 分 | 冒煙測試（見下方） | A、B |
| 12–15 分 | 緩衝。出問題時查「出事怎麼辦」 | |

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
| LED 亮但馬達不動 | Pi 4 light-01 是否在跑、電池 | 重貼「啟動」視窗 4（會先檢查是否已在跑）；確定在跑但還是不動，用視窗 4 下方的「重開 light-01」 |
| 右鍵沒音樂 | music-01 是否在跑、音響電源與音量 | 重貼「啟動」視窗 5 |
| 全部沒反應 | 熱點是否斷、Node-RED 是否在跑 | 重開熱點後等 Pi 重連；重開 Node-RED 後重開 button_preview |
| 5 分鐘內修不好 | — | **直接播備用影片**，口頭講解流程 |

## 結束收拾
- [ ] 先拔馬達電池，再關 Pi 4。
- [ ] 停 desk-01 前 LED 應為熄。
- [ ] 撕掉膠帶，教室恢復原狀。

## 附錄：建立本機啟動腳本（放在各台 `data/`，不進 Git）

腳本內含 MQTT 密碼，所以放在不進 Git 的 `data/`，權限設 700。下面每塊都是整塊貼上：有密碼的會先問密碼（輸入時不會顯示），然後自動產生腳本。密碼裡如果有單引號 `'`，就不能用這個方法。

**Pi 5 `data/start-node-red.sh`**　在：Pi 5
```bash
cd ~/workspace/MagicBlank && cat > data/start-node-red.sh <<'EOF'
#!/bin/sh
cd "$(dirname "$0")/../iot/local" || exit 1
mkdir -p ../../data/logs
PATH="$HOME/.local/node22/bin:$PATH"
export PATH
npm run node-red 2>&1 | tee -a ../../data/logs/node-red.log
EOF
chmod 700 data/start-node-red.sh && echo 建立完成
```

**Pi 5 `data/start-desk-01.sh`**　在：Pi 5
```bash
cd ~/workspace/MagicBlank && read -rsp 'desk01 密碼: ' PW && echo && cat > data/start-desk-01.sh <<EOF
#!/bin/sh
cd "\$(dirname "\$0")/.." || exit 1
mkdir -p data/logs
export MQTT_HOST=127.0.0.1
export MQTT_USERNAME=desk01
export MQTT_PASSWORD='$PW'
export GHOSTTOUCH_LED_DRIVER=gpio
export GHOSTTOUCH_GPIO_CHIP=gpiochip0
export GHOSTTOUCH_LED_GPIO_PIN=17
export GHOSTTOUCH_GPIOD_API=v2
node iot/local/v1-device.mjs 2>&1 | tee -a data/logs/desk-01.log
EOF
chmod 700 data/start-desk-01.sh && unset PW && echo 建立完成
```

**Pi 4 `data/start-music-01.sh`**　在：Pi 4（參數與 [HANDOVER 步驟 D-5](HANDOVER.md) 相同）
```bash
cd ~/workspace/MagicBlank && read -rsp 'music01 密碼: ' PW && echo && cat > data/start-music-01.sh <<EOF
#!/bin/sh
cd "\$(dirname "\$0")/.." || exit 1
mkdir -p data/logs
export MQTT_HOST=magicblank.local
export MQTT_USERNAME=music01
export MQTT_PASSWORD='$PW'
export GHOSTTOUCH_MUSIC_DEVICE_ID=music-01
export GHOSTTOUCH_MUSIC_DRIVER=mpv
export GHOSTTOUCH_MUSIC_DIR=data/music
export GHOSTTOUCH_AUDIO_DEVICE=alsa/plughw:CARD=Headphones
export GHOSTTOUCH_MUSIC_VOLUME=80
node iot/local/v1-music-device.mjs 2>&1 | tee -a data/logs/music-01.log
EOF
chmod 700 data/start-music-01.sh && unset PW && echo 建立完成
```

`data/start-light-01.sh` 已經在 Pi 4 上，這裡不重寫。

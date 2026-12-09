// 展示頁：讀取視覺程式（vision.button_preview --web）的 /events 逐幀狀態與 /stream.mjpg 畫面。
// 燈為畫面模擬（尚未連接 Pi 4）；音樂在本瀏覽器播放使用者選擇的本機檔案，不上傳。
import { ACTIONS, buttonsFromChoice, createController, DEFAULT_BUTTONS } from './demo-logic.mjs';

const $ = id => document.getElementById(id);
const STATE_TEXT = {
  need_release: '請先抬手', hover: '懸空', candidate: '確認中', pressed: '按下', blocked: '空隙碰桌', lost: '看不到指尖',
};
const EVENT_TEXT = { touch_down: '按下', touch_up: '放開', tracking_lost: '追蹤遺失' };
const ZONE_TEXT = { left: '左鍵', right: '右鍵' };
const METER = { min: -20, max: 120 };

const DEFAULT_CHOICE = Object.fromEntries(DEFAULT_BUTTONS.map(b => [b.zone, b.action]));
const CHOICE_KEY = 'magicblank-demo-buttons';
let choice = loadChoice();
let controller = createController(buttonsFromChoice(choice));
const music = { audio: new Audio(), tracks: [], index: 0 };
let lightOn = false;
let lastFrameMs = 0;
let lastFrame = null;

$('long-s').textContent = DEFAULT_BUTTONS.find(b => b.action === 'music_control').longPressMs / 1000;

// ---- 按鍵功能設定（只存在這台瀏覽器）----
function loadChoice() {
  try {
    const saved = JSON.parse(localStorage.getItem(CHOICE_KEY));
    if (saved && ['left', 'right'].every(zone => saved[zone] in ACTIONS)) return saved;
  } catch { /* 讀不到就用預設 */ }
  return { ...DEFAULT_CHOICE };
}

function applyChoice(next, announce) {
  choice = next;
  controller = createController(buttonsFromChoice(choice)); // 換設定時取消進行中的按壓
  localStorage.setItem(CHOICE_KEY, JSON.stringify(choice));
  for (const zone of ['left', 'right']) $(`choice-${zone}`).value = choice[zone];
  for (const [name, action] of [['light', 'light_toggle'], ['music', 'music_control']]) {
    const zones = ['left', 'right'].filter(zone => choice[zone] === action);
    const key = $(`key-${name}`);
    key.textContent = zones.length ? zones.map(zone => ZONE_TEXT[zone]).join('＋') : '未指派';
    key.classList.toggle('none', !zones.length);
    $(`tag-${name}`).textContent = zones.length === 1 && DEFAULT_CHOICE[zones[0]] === action ? '預設' : '自訂';
  }
  if (announce) toast(`左鍵：${ACTIONS[choice.left]}　右鍵：${ACTIONS[choice.right]}`);
}

for (const zone of ['left', 'right']) {
  const select = $(`choice-${zone}`);
  for (const [value, text] of Object.entries(ACTIONS)) select.add(new Option(text + (DEFAULT_CHOICE[zone] === value ? '（預設）' : ''), value));
  select.addEventListener('change', () => applyChoice({ ...choice, [zone]: select.value }, true));
}
$('reset-buttons').addEventListener('click', () => applyChoice({ ...DEFAULT_CHOICE }, true));
applyChoice(choice, false);

// ---- 影像串流：伺服器晚啟動或重啟時，<img> 不會自己重連，這裡每 2 秒重試 ----
$('stream').addEventListener('error', () => {
  setTimeout(() => { $('stream').src = `/stream.mjpg?t=${Date.now()}`; }, 2000);
});

// ---- 事件串流 ----
const source = new EventSource('/events');
source.onmessage = message => {
  const frame = JSON.parse(message.data);
  lastFrameMs = performance.now();
  lastFrame = frame;
  render(frame);
  for (const action of controller.handle(frame, performance.now())) perform(action);
  if (frame.event) log(frame);
};
source.onerror = () => setPill('pill-camera', 'bad', '相機 斷線');

setInterval(() => {
  const now = performance.now();
  for (const action of controller.tick(now)) perform(action);
  const progress = controller.longPressProgress(now);
  $('ring').style.setProperty('--p', progress ?? 0);
  const stale = now - lastFrameMs > 1500;
  $('no-signal').hidden = !stale;
  if (stale) setPill('pill-camera', lastFrameMs ? 'warn' : 'bad', lastFrameMs ? '相機 無新畫面' : '相機 等待中');
}, 50);

// ---- 畫面 ----
function render(frame) {
  setPill('pill-camera', 'ok', '相機 即時');
  const mqtt = frame.mqtt;
  if (mqtt === 'active') setPill('pill-mqtt', 'ok', 'MQTT 已握手');
  else if (mqtt === 'handshaking') setPill('pill-mqtt', 'warn', 'MQTT 握手中');
  else if (mqtt === 'disconnected') setPill('pill-mqtt', 'bad', 'MQTT 斷線');
  else setPill('pill-mqtt', '', 'MQTT 未啟用');

  const state = frame.valid === false && frame.state !== 'pressed' ? 'lost' : frame.state;
  const chip = $('state-chip');
  chip.className = `state-chip ${state}`;
  chip.textContent = STATE_TEXT[state] ?? state;

  const h = frame.height_px;
  $('height-value').textContent = h == null ? '—' : `${h.toFixed(1)} px`;
  $('meter-fill').style.width = `${h == null ? 0 : percent(h)}%`;
  $('tick-enter').style.left = `${percent(frame.enter_px)}%`;
  $('tick-exit').style.left = `${percent(frame.exit_px)}%`;

  const action = frame.state === 'pressed' || frame.state === 'candidate' ? choice[frame.zone] : null;
  for (const [name, cardAction] of [['light', 'light_toggle'], ['music', 'music_control']]) {
    const card = $(`card-${name}`);
    card.classList.toggle('pressed', action === cardAction && frame.state === 'pressed');
    card.classList.toggle('arming', action === cardAction && frame.state === 'candidate');
  }
}

function percent(value) {
  return Math.max(0, Math.min(100, ((value - METER.min) / (METER.max - METER.min)) * 100));
}

function setPill(id, level, text) {
  const pill = $(id);
  pill.className = `pill ${level}`;
  pill.lastChild.textContent = text;
}

// ---- 動作 ----
function perform(action) {
  if (action.type === 'slide_next') {
    log(null, `${ZONE_TEXT[action.zone]} → 簡報下一頁（示範）`);
    return toast('簡報下一頁（示範功能，未連接設備）');
  }
  const card = $(action.type === 'light_toggle' ? 'card-light' : 'card-music');
  card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
  if (action.type === 'light_toggle') {
    lightOn = !lightOn;
    $('card-light').classList.toggle('on', lightOn);
    $('light-state').textContent = lightOn ? '開' : '關';
    log(null, `燈 → ${lightOn ? '開' : '關'}（模擬）`);
  } else if (action.type === 'play_pause') {
    if (!music.tracks.length) return toast('請先按「載入音樂」選擇 mp3');
    if (music.audio.paused) music.audio.play().catch(() => toast('瀏覽器阻擋播放，請先點一下頁面'));
    else music.audio.pause();
  } else if (action.type === 'next_track') {
    if (!music.tracks.length) return toast('請先按「載入音樂」選擇 mp3');
    loadTrack((music.index + 1) % music.tracks.length, true);
    log(null, `下一首：${music.tracks[music.index].name}`);
  }
}

function loadTrack(index, play) {
  music.index = index;
  const track = music.tracks[index];
  music.audio.src = track.url;
  $('track-name').textContent = `${index + 1} / ${music.tracks.length} · ${track.name}`;
  if (play) music.audio.play().catch(() => toast('瀏覽器阻擋播放，請先點一下頁面'));
  updateMusic();
}

function updateMusic() {
  const playing = !music.audio.paused;
  $('card-music').classList.toggle('playing', playing);
  $('music-state').textContent = !music.tracks.length ? '尚未載入' : playing ? '播放中' : '暫停';
}
music.audio.addEventListener('play', () => { updateMusic(); log(null, '音樂 → 播放'); });
music.audio.addEventListener('pause', () => { updateMusic(); if (!music.audio.ended) log(null, '音樂 → 暫停'); });
music.audio.addEventListener('ended', () => loadTrack((music.index + 1) % music.tracks.length, true));

$('music-files').addEventListener('change', event => {
  for (const track of music.tracks) URL.revokeObjectURL(track.url);
  music.tracks = [...event.target.files]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))
    .map(file => ({ name: file.name.replace(/\.[^.]+$/, ''), url: URL.createObjectURL(file) }));
  if (music.tracks.length) { loadTrack(0, false); toast(`已載入 ${music.tracks.length} 首，短按音樂鍵開始播放`); }
});

// ---- 紀錄與提示 ----
function log(frame, text) {
  const item = document.createElement('li');
  const time = document.createElement('time');
  time.textContent = new Date().toLocaleTimeString('zh-TW', { hour12: false });
  const body = document.createElement('span');
  const tail = document.createElement('span');
  if (frame) {
    body.textContent = `${ZONE_TEXT[frame.zone] ?? ''}${EVENT_TEXT[frame.event] ?? frame.event}`;
    if (frame.event === 'tracking_lost') body.className = 'warn';
    tail.className = 'muted small';
    tail.textContent = frame.press_id ? `#${frame.press_id}` : '';
  } else {
    body.textContent = text;
    body.className = 'act';
  }
  item.append(time, body, tail);
  $('log').prepend(item);
  while ($('log').children.length > 8) $('log').lastChild.remove();
}

let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

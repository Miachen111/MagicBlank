import {
  DEFAULT_LONG_PRESS_MS,
  VALID_ACTIONS,
  assertButtonsConfig,
  createSimulation,
  validateEventSequence,
  validateSimulatedEvent,
} from '../iot/simulation.mjs';
import { createBridgeState, resolveBridgeUrl } from './bridge-state.mjs';

const ACTION_META = Object.freeze({
  light_toggle: { label: '燈', optionText: 'light_toggle · 電燈按壓開關（light-01）' },
  music_control: { label: '音樂', optionText: 'music_control · 音樂控制（短按播／暫停、長按切歌）' },
});
const ZONE_DEFAULT_POINTS = Object.freeze({
  left: { x: 0.46, y: 0.20 },
  right: { x: 0.64, y: 0.29 },
});

const byId = id => document.getElementById(id);
const surface = byId('surface');
const cursor = byId('cursor');
const zonesContainer = byId('zones');

let buttons = [];
let defaultLongPressMs = DEFAULT_LONG_PRESS_MS;
let examples = [];
let receiver = null;
let sessionId = null;
let sequence = 0;
let pressCounter = 0;
let connected = true;
let playing = false;
let heldZone = null;
let heldPressId = null;
let position = null;
let lastHeightPx = null;
let pressedZone = null;
let activePressId = null;
let generation = 0;
let commandNumber = 0;
let lightPressCount = 0;
let musicPlaying = false;
let musicTrack = 1;
let offlineTickTimer = null;

// Local Node-RED WebSocket bridge state (opt-in; offline mode remains default).
let mode = 'offline'; // 'offline' | 'bridge'
let socket = null;
let wsConnected = false;
let mqttOnline = false;
let lastHoverSentAt = 0;
let sweepTimer = null;
const bridgeState = createBridgeState();

function log(message) {
  const item = document.createElement('li');
  item.textContent = message;
  byId('log').prepend(item);
  while (byId('log').children.length > 12) byId('log').lastElementChild.remove();
}

function renderLed(ledValue) {
  byId('led').classList.toggle('on', ledValue === true);
  if (mode === 'offline') {
    byId('led-label').textContent = lightPressCount === 0
      ? '電燈開關（待觸發）'
      : `電燈開關已送出按壓 × ${lightPressCount}（模擬）`;
    return;
  }
  if (ledValue === null) {
    byId('led-label').textContent = '模擬 LED 狀態未知';
  } else {
    byId('led-label').textContent = `模擬 LED 已${ledValue ? '開' : '關'}`;
  }
}

function renderMusic() {
  byId('music-indicator').classList.toggle('playing', musicPlaying);
  byId('music-label').textContent = `模擬音樂：${musicPlaying ? '播放中' : '已暫停'} · 第 ${musicTrack} 首`;
}

function applyMusicAction(action) {
  if (action === 'music_play_pause') {
    musicPlaying = !musicPlaying;
    renderMusic();
    byId('report').textContent = `模擬音樂：${musicPlaying ? '開始播放' : '已暫停'}（短按放開）`;
    log(`music · ${musicPlaying ? 'play' : 'pause'} · 第 ${musicTrack} 首（模擬）`);
  } else if (action === 'music_next') {
    musicTrack += 1;
    musicPlaying = true;
    renderMusic();
    byId('report').textContent = `模擬音樂：切至第 ${musicTrack} 首（長按達門檻）`;
    log(`music · next_track → 第 ${musicTrack} 首（模擬）`);
  }
}

function draw() {
  cursor.hidden = !position;
  if (position) {
    cursor.style.left = `${position.x * 100}%`;
    cursor.style.top = `${position.y * 100}%`;
  }
  const snap = mode === 'offline' && receiver ? receiver.snapshot() : null;
  for (const card of zonesContainer.querySelectorAll('.zone-card')) {
    const zone = card.dataset.zone;
    const isPressed = zone === pressedZone;
    card.classList.toggle('pressed', isPressed);
    const fill = card.querySelector('.zone-progress-fill');
    const note = card.querySelector('.zone-note');
    const button = buttons.find(item => item.zone === zone);
    if (fill) {
      const pct = isPressed && snap?.longPressProgress !== null && snap?.longPressProgress !== undefined
        ? Math.round(snap.longPressProgress * 100)
        : 0;
      fill.style.width = `${pct}%`;
    }
    if (note && button) {
      if (!button.enabled) {
        note.textContent = '此 zone 目前停用';
      } else if (isPressed && button.action === 'music_control') {
        note.textContent = snap?.longPressFired
          ? '已切下一首（放開不再切換）'
          : `按住中…達 ${button.long_press_ms} ms 立即切下一首`;
      } else if (isPressed) {
        note.textContent = `按壓中（press_id=${activePressId ?? '—'}）`;
      } else if (button.action === 'music_control') {
        note.textContent = `短按放開播／暫停 · 長按 ${button.long_press_ms} ms 切歌`;
      } else {
        note.textContent = 'touch_down 送一次按壓開關命令（light-01）';
      }
    }
  }
  byId('zone-state').textContent = pressedZone ? `${pressedZone} / press_id=${activePressId ?? '—'}` : '—';
  const coordText = position ? `${position.x.toFixed(3)}, ${position.y.toFixed(3)}` : '—';
  const heightText = lastHeightPx === null ? 'null' : `${lastHeightPx.toFixed(1)} px`;
  byId('coordinates').textContent = position ? `${coordText} · height_px=${heightText}` : '—';
}

function updateBridgeControls() {
  const ready = mode === 'bridge' && wsConnected && mqttOnline;
  const interactive = mode === 'bridge' ? ready && !playing : connected && !playing;
  byId('play').disabled = !interactive;
  byId('lost').disabled = !interactive;
  byId('connection').disabled = mode === 'bridge' ? !wsConnected : false;
  for (const btn of zonesContainer.querySelectorAll('.zone-press')) {
    btn.disabled = !interactive;
  }
  if (mode === 'bridge') {
    byId('connection-state').textContent = !wsConnected
      ? 'WebSocket 未連線（請確認 Node-RED 與橋接流程）'
      : mqttOnline
        ? 'WebSocket 已連線 · Node-RED MQTT 已連線'
        : 'WebSocket 已連線 · Node-RED MQTT 離線';
  }
}

function resetLocalPointer() {
  sessionId = crypto.randomUUID();
  sequence = 0;
  pressCounter = 0;
  heldZone = null;
  heldPressId = null;
  position = null;
  lastHeightPx = null;
  pressedZone = null;
  activePressId = null;
  lastHoverSentAt = 0;
}

function newSession() {
  generation += 1;
  resetLocalPointer();
  receiver = createSimulation(buttons, 'desk-01', sessionId);
  lightPressCount = 0;
  byId('tracking').textContent = connected ? '尚未追蹤' : 'offline · 已取消按壓';
  byId('touch-state').textContent = '尚未收到按下';
  byId('report').textContent = '尚無本工作階段回報';
  renderLed(null);
  renderMusic();
  draw();
}

function handleOfflineAction(action, zone) {
  if (!action) return;
  if (action === 'music_play_pause' || action === 'music_next') {
    applyMusicAction(action);
    return;
  }
  if (action === 'light_toggle') {
    const commandId = `mock-${++commandNumber}`;
    const currentGeneration = generation;
    byId('report').textContent = `${commandId} · 等待 light-01 按壓開關回報`;
    log(`command ${commandId} · light-01 press_switch (zone=${zone}，模擬)`);
    setTimeout(() => {
      if (mode !== 'offline' || !connected || generation !== currentGeneration) return;
      lightPressCount += 1;
      renderLed(true);
      byId('report').textContent = `${commandId} · light-01 已按壓開關並回中立（模擬）`;
      log(`state ${commandId} · light-01 press_switch applied（模擬，不保存燈狀態）`);
    }, 350); // Visible teaching delay, not a measured hardware/network latency.
  }
}

function receiveOffline(event) {
  const result = receiver.receive(event);
  if (!result.accepted) { log(`拒絕：${result.reason}`); return; }
  position = event.event === 'tracking_lost' ? null : { x: event.x, y: event.y };
  lastHeightPx = event.height_px;
  pressedZone = result.pressedZone;
  activePressId = result.pressId;
  byId('tracking').textContent = event.event === 'tracking_lost' ? 'lost · 已取消按壓'
    : pressedZone ? `pressed · 按壓 ${pressedZone}` : 'hover · 已追蹤';
  if (event.event !== 'hover') {
    log(`touch #${event.seq} ${event.event} zone=${event.zone ?? 'null'} press_id=${event.press_id ?? 'null'}${result.reason ? ` · ${result.reason}` : ''}`);
  }
  if (event.event === 'touch_down') {
    byId('touch-state').textContent = result.action
      ? `已偵測按下 zone=${event.zone}（模擬）`
      : `按下 zone=${event.zone}：${result.reason || '按住中'}`;
  }
  if (result.action) {
    handleOfflineAction(result.action, result.zone ?? event.zone);
  }
  draw();
}

function sendBridge(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function buildV2Event(name, { point = position, zone = null, pressId = null } = {}) {
  const lost = name === 'tracking_lost';
  return {
    schema_version: 2,
    device_id: 'desk-01',
    session_id: sessionId,
    seq: ++sequence,
    timestamp_ms: Date.now(),
    source: 'simulated',
    mode: 'pinch',
    event: name,
    zone: name === 'touch_down' || name === 'touch_up' ? zone : null,
    press_id: name === 'hover' ? null : pressId,
    x: lost ? null : point.x,
    y: lost ? null : point.y,
    height_px: null,
    confidence: null,
  };
}

function sendBridgeTouch(name, options = {}) {
  if (!wsConnected || !mqttOnline) return;
  const lost = name === 'tracking_lost';
  if (lost && sequence === 0) return;
  if (!lost && !options.point && !position) return;
  const now = performance.now();
  if (name === 'hover' && sequence > 0 && now - lastHoverSentAt < 50) return;
  if (name === 'hover') lastHoverSentAt = now;
  const event = buildV2Event(name, options);
  sendBridge({ type: 'touch', event });
}

function emit(name, options = {}) {
  if (mode === 'bridge') {
    sendBridgeTouch(name, options);
    return;
  }
  if (!connected) return;
  const lost = name === 'tracking_lost';
  if (!lost && !options.point && !position) return;
  receiveOffline(buildV2Event(name, options));
}

function handleBridgeMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'status') {
    mqttOnline = msg.mqttOnline === true;
    if (!mqttOnline) {
      resetLocalPointer();
      const cleared = bridgeState.disconnect('Node-RED MQTT 離線，設備狀態未知');
      byId('tracking').textContent = 'offline · 已取消按壓';
      byId('report').textContent = cleared.reportText;
      renderLed(null);
      draw();
    } else if (!bridgeState.snapshot().pendingId && msg.led === null) {
      renderLed(null);
    }
    if (msg.message) log(msg.message);
    updateBridgeControls();
    return;
  }
  if (msg.type === 'touch') {
    const diag = msg.diagnostic ?? {};
    if (!diag.accepted) {
      if (diag.reason) log(`拒絕：${diag.reason}`);
      return;
    }
    const event = msg.event;
    if (event) {
      position = event.event === 'tracking_lost' ? null : { x: event.x, y: event.y };
      lastHeightPx = event.height_px ?? null;
      if (event.event === 'tracking_lost' || event.event === 'touch_up') {
        pressedZone = null;
        activePressId = null;
      } else if (event.event === 'touch_down') {
        pressedZone = event.zone;
        activePressId = event.press_id;
      }
      byId('tracking').textContent = event.event === 'tracking_lost' ? 'lost · 已取消按壓'
        : pressedZone ? `pressed · 按壓 ${pressedZone}` : 'hover · 已追蹤';
      if (event.event !== 'hover') {
        log(`touch #${event.seq} ${event.event} zone=${event.zone ?? 'null'} press_id=${event.press_id ?? 'null'}${diag.reason ? ` · ${diag.reason}` : ''}`);
      }
      if (event.event === 'touch_down') {
        byId('touch-state').textContent = msg.action
          ? `已偵測按下 zone=${event.zone}（已送往 Node-RED）`
          : `按下 zone=${event.zone}：${diag.reason || '按住中'}`;
      }
      draw();
    }
    return;
  }
  if (msg.type === 'music') {
    applyMusicAction(msg.action);
    return;
  }
  if (msg.type === 'command') {
    const res = bridgeState.onCommand(msg.command);
    if (res.accepted) {
      byId('report').textContent = res.reportText;
      log(`command ${msg.command.command_id} · led=${msg.command.value ? 'on' : 'off'}（等待回報）`);
    }
    return;
  }
  if (msg.type === 'state') {
    const res = bridgeState.onState(msg.state);
    if (!res.accepted) {
      if (res.expired) {
        renderLed(null);
        byId('report').textContent = res.expired.reportText;
        log(`FAIL: ${res.expired.reportText}`);
      }
      return;
    }
    renderLed(res.led);
    byId('report').textContent = res.reportText;
    log(`${res.verdict}: ${res.reportText}`);
    return;
  }
  if (msg.type === 'timeout') {
    const res = bridgeState.onTimeout();
    renderLed(res.led);
    byId('report').textContent = res.reportText;
    log(`FAIL: ${res.reportText}`);
    return;
  }
  if (msg.type === 'error' && msg.message) {
    log(msg.message);
  }
}

function enterOfflineMode() {
  mode = 'offline';
  playing = false;
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
  if (socket) {
    const closing = socket;
    socket = null;
    closing.onopen = closing.onmessage = closing.onclose = closing.onerror = null;
    closing.close();
  }
  wsConnected = false;
  mqttOnline = false;
  connected = true;
  byId('mode-badge').textContent = 'SIMULATED · 離線模擬';
  byId('mode-badge').classList.remove('bridge');
  byId('bridge').textContent = '連接本機 Node-RED';
  byId('connection').textContent = '暫停模擬連線';
  byId('led-source').textContent = '每次 touch_down 送一次按壓命令（模擬）';
  byId('status-caption').textContent = '未接 MQTT、Node-RED 或 GPIO。未做硬體實測；模擬回報不代表實體設備已動作。';
  byId('connection-state').textContent = '離線模擬 · 可操作';
  byId('message').textContent = '已切回離線模擬。請點按下方左／右鍵模擬區，或調整各 zone 功能。';
  newSession();
  updateBridgeControls();
}

function enterBridgeMode() {
  let wsUrl;
  try { wsUrl = resolveBridgeUrl(window.location.search); }
  catch (error) {
    byId('message').textContent = `橋接設定無效：${error.message}`;
    return;
  }
  mode = 'bridge';
  playing = false;
  wsConnected = false;
  mqttOnline = false;
  resetLocalPointer();
  bridgeState.reset();
  renderLed(null);
  draw();

  byId('mode-badge').textContent = 'SIMULATED · 本機 Node-RED 橋接';
  byId('mode-badge').classList.add('bridge');
  byId('bridge').textContent = '切回離線模擬';
  byId('connection').textContent = '重設新一輪模擬';
  byId('led-source').textContent = '來自本機模擬 LED 執行端回報（d1 simulation）';
  byId('status-caption').textContent = `本機橋接 ${wsUrl}（127.0.0.1）；未做硬體實測，模擬回報不代表實體設備已動作。`;
  byId('tracking').textContent = '尚未追蹤';
  byId('touch-state').textContent = '尚未收到按下';
  byId('report').textContent = '連線本機 Node-RED 中…';
  byId('message').textContent = `正在連接 ${wsUrl}… 請確認已匯入「B｜網頁控制台橋接」並啟動 mock-device --follow-simulated-sessions。`;
  updateBridgeControls();

  const ws = new WebSocket(wsUrl);
  socket = ws;
  sweepTimer = setInterval(() => {
    const expired = bridgeState.sweep();
    if (expired) {
      renderLed(expired.led);
      byId('report').textContent = expired.reportText;
      log(`FAIL: ${expired.reportText}`);
    }
  }, 250);

  ws.onopen = () => {
    if (socket !== ws) return;
    wsConnected = true;
    resetLocalPointer();
    bridgeState.reset();
    sendBridge({ type: 'buttons', buttons });
    sendBridge({ type: 'reset' });
    byId('report').textContent = '尚無本工作階段回報';
    byId('message').textContent = '已連接本機 Node-RED：可操作下方左／右鍵模擬區或點「播放共用範例」。';
    log(`WebSocket 已連線：${wsUrl}`);
    updateBridgeControls();
  };

  ws.onmessage = event => {
    if (socket !== ws) return;
    let data;
    try { data = JSON.parse(event.data); }
    catch { return; }
    handleBridgeMessage(data);
  };

  ws.onerror = () => {
    if (socket !== ws) return;
    log('WebSocket 連線錯誤，請確認 Node-RED 與「B｜網頁控制台橋接」分頁已部署');
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    wsConnected = false;
    mqttOnline = false;
    playing = false;
    resetLocalPointer();
    const cleared = bridgeState.disconnect('WebSocket 已斷線，設備狀態未知');
    renderLed(null);
    draw();
    byId('tracking').textContent = 'offline · 已取消按壓';
    byId('report').textContent = cleared.reportText;
    byId('message').textContent = 'WebSocket 已斷線。可點「切回離線模擬」或重新連接本機 Node-RED。';
    log('WebSocket 已中斷，清除待回報與狀態');
    updateBridgeControls();
  };
}

function pointOf(event) {
  const rect = surface.getBoundingClientRect();
  const point = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  return point.x >= 0 && point.x < 1 && point.y >= 0 && point.y < 1 ? point : null;
}

function loseTracking() {
  const cancelledPressId = heldPressId;
  heldZone = null;
  heldPressId = null;
  emit('tracking_lost', { pressId: cancelledPressId });
}

function updateZoneAction(zone, nextAction) {
  if (!VALID_ACTIONS.includes(nextAction)) {
    log(`拒絕：功能 ${nextAction} 不在白名單內`);
    return;
  }
  const nextButtons = buttons.map(button => {
    if (button.zone !== zone) return button;
    const updated = {
      zone: button.zone,
      label: ACTION_META[nextAction].label,
      action: nextAction,
      enabled: button.enabled,
    };
    if (nextAction === 'music_control') {
      updated.long_press_ms = Number.isSafeInteger(button.long_press_ms) && button.long_press_ms > 0
        ? button.long_press_ms
        : defaultLongPressMs;
    }
    return updated;
  });
  assertButtonsConfig({ schema_version: 2, buttons: nextButtons });
  buttons = nextButtons;
  if (receiver) receiver.setButtons(buttons);
  if (mode === 'bridge' && wsConnected) {
    sendBridge({ type: 'buttons', buttons });
  }
  log(`設定已更新：zone=${zone} → ${nextAction}`);
  renderZoneCards();
  updateBridgeControls();
  draw();
}

function pressZoneStart(zone) {
  if (playing || heldZone !== null) return;
  if (mode === 'offline' && !connected) return;
  if (mode === 'bridge' && (!wsConnected || !mqttOnline)) return;
  const point = position ?? ZONE_DEFAULT_POINTS[zone];
  lastHoverSentAt = 0;
  emit('hover', { point });
  const nextPressId = ++pressCounter;
  heldZone = zone;
  heldPressId = nextPressId;
  emit('touch_down', { point, zone, pressId: nextPressId });
}

function pressZoneRelease() {
  if (playing || !heldZone || heldPressId === null) return;
  const zone = heldZone;
  const pressId = heldPressId;
  const point = position ?? ZONE_DEFAULT_POINTS[zone];
  heldZone = null;
  heldPressId = null;
  emit('touch_up', { point, zone, pressId });
}

function renderZoneCards() {
  zonesContainer.innerHTML = '';
  for (const button of buttons) {
    const card = document.createElement('div');
    card.className = `zone-card${button.enabled ? '' : ' disabled'}`;
    card.dataset.zone = button.zone;

    const header = document.createElement('div');
    header.className = 'zone-header';
    const title = document.createElement('strong');
    title.textContent = button.zone === 'left' ? `左鍵：${button.label}` : `右鍵：${button.label}`;
    const tag = document.createElement('span');
    tag.textContent = `zone=${button.zone}`;
    header.append(title, tag);

    const configLabel = document.createElement('label');
    configLabel.className = 'zone-config';
    configLabel.textContent = '功能設定（白名單）';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${button.zone} 鍵功能設定`);
    for (const action of VALID_ACTIONS) {
      const opt = document.createElement('option');
      opt.value = action;
      opt.textContent = ACTION_META[action].optionText;
      opt.selected = button.action === action;
      select.append(opt);
    }
    select.addEventListener('change', event => updateZoneAction(button.zone, event.target.value));
    configLabel.append(select);

    const pressBtn = document.createElement('button');
    pressBtn.type = 'button';
    pressBtn.className = 'zone-press';
    pressBtn.textContent = `按住模擬 ${button.zone === 'left' ? '左鍵 (left)' : '右鍵 (right)'}`;
    pressBtn.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      pressZoneStart(button.zone);
    });

    const track = document.createElement('div');
    track.className = 'zone-progress-track';
    const fill = document.createElement('div');
    fill.className = 'zone-progress-fill';
    track.append(fill);

    const note = document.createElement('div');
    note.className = 'zone-note';

    card.append(header, configLabel, pressBtn, track, note);
    zonesContainer.append(card);
  }
}

async function start() {
  const responses = await Promise.all([fetch('../shared/buttons.json'), fetch('../shared/events.example.json')]);
  if (responses.some(response => !response.ok)) throw new Error('共用 JSON 載入失敗');
  const [config, fixtures] = await Promise.all(responses.map(response => response.json()));
  assertButtonsConfig(config);
  if (!Array.isArray(fixtures) || fixtures.length === 0 || !fixtures.every(validateSimulatedEvent)) {
    throw new Error('共用觸控事件範例不符合 v2 格式');
  }
  validateEventSequence(fixtures);

  buttons = config.buttons;
  const musicBtn = buttons.find(b => b.action === 'music_control');
  if (musicBtn && Number.isSafeInteger(musicBtn.long_press_ms)) {
    defaultLongPressMs = musicBtn.long_press_ms;
  }
  examples = fixtures;
  renderZoneCards();
  newSession();

  offlineTickTimer = setInterval(() => {
    if (mode !== 'offline' || !connected || !receiver) return;
    const triggered = receiver.tick();
    if (triggered?.action) {
      log(`long_press zone=${triggered.zone} press_id=${triggered.pressId} · ${triggered.reason}`);
      handleOfflineAction(triggered.action, triggered.zone);
    }
    if (pressedZone) draw();
  }, 100);

  byId('connection-state').textContent = '離線模擬 · 可操作';
  for (const id of ['play', 'lost', 'connection', 'bridge']) byId(id).disabled = false;
  updateBridgeControls();
  byId('message').textContent = '請移入游標區並點按下方左／右鍵模擬按鈕，或點「播放共用範例」。';

  surface.addEventListener('pointermove', event => {
    if (playing) return;
    if (mode === 'offline' && !connected) return;
    if (mode === 'bridge' && (!wsConnected || !mqttOnline)) return;
    const point = pointOf(event);
    if (!point) return;
    if (event.buttons && !heldZone) return;
    emit('hover', { point });
  });

  window.addEventListener('pointerup', event => {
    if (event.button !== 0 || playing || !heldZone) return;
    pressZoneRelease();
  });

  surface.addEventListener('pointercancel', () => {
    if (playing) return;
    if (mode === 'offline' ? connected : wsConnected && mqttOnline) loseTracking();
  });
  window.addEventListener('blur', () => {
    if (playing) return;
    if (mode === 'offline' ? connected : wsConnected && mqttOnline) loseTracking();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || playing) return;
    if (mode === 'offline' ? connected : wsConnected && mqttOnline) loseTracking();
  });
  byId('lost').addEventListener('click', loseTracking);

  byId('connection').addEventListener('click', () => {
    if (mode === 'bridge') {
      resetLocalPointer();
      const cleared = bridgeState.reset();
      byId('tracking').textContent = '尚未追蹤';
      byId('touch-state').textContent = '尚未收到按下';
      byId('report').textContent = cleared.reportText;
      renderLed(null);
      draw();
      sendBridge({ type: 'reset' });
      byId('message').textContent = '已重設新一輪模擬：可操作左／右鍵模擬區，或在終端機執行 publish-events。';
      return;
    }
    connected = !connected;
    newSession();
    byId('connection-state').textContent = connected ? '離線模擬 · 可操作' : 'offline · 模擬已暫停';
    byId('connection').textContent = connected ? '暫停模擬連線' : '恢復模擬連線';
    updateBridgeControls();
    log(connected ? '模擬恢復：新 session，不重播舊事件' : '模擬中斷：清除按壓及待回報');
  });

  byId('bridge').addEventListener('click', () => {
    if (mode === 'offline') enterBridgeMode();
    else enterOfflineMode();
  });

  byId('play').addEventListener('click', async () => {
    playing = true;
    const currentGeneration = ++generation;
    updateBridgeControls();
    if (mode === 'bridge') {
      resetLocalPointer();
      bridgeState.reset();
      renderLed(null);
      draw();
      sendBridge({ type: 'buttons', buttons });
      sendBridge({ type: 'reset' });
      byId('message').textContent = '正在透過本機 Node-RED 播放 shared/events.example.json（v2 模擬資料）。';
      await new Promise(resolve => setTimeout(resolve, 150));
      for (const fixture of examples) {
        if (mode !== 'bridge' || !wsConnected || !mqttOnline || generation !== currentGeneration) break;
        if (fixture.press_id && fixture.press_id > pressCounter) pressCounter = fixture.press_id;
        sendBridge({
          type: 'touch',
          event: { ...fixture, session_id: sessionId, seq: ++sequence, timestamp_ms: Date.now() },
        });
        await new Promise(resolve => setTimeout(resolve, 650));
      }
      playing = false;
      updateBridgeControls();
      if (mode === 'bridge') byId('message').textContent = '範例播放已結束；可繼續操作左／右鍵或重設新一輪模擬。';
      return;
    }
    newSession();
    const offlineGen = generation;
    byId('message').textContent = '正在播放 shared/events.example.json（v2 預錄模擬資料）。';
    for (const fixture of examples) {
      if (mode !== 'offline' || !connected || generation !== offlineGen) break;
      if (fixture.press_id && fixture.press_id > pressCounter) pressCounter = fixture.press_id;
      receiveOffline({ ...fixture, session_id: sessionId, seq: ++sequence });
      await new Promise(resolve => setTimeout(resolve, 650));
    }
    playing = false;
    updateBridgeControls();
    if (mode === 'offline') byId('message').textContent = '範例播放已結束；可回到下方左／右鍵操作。';
  });
}

start().catch(error => {
  byId('connection-state').textContent = '載入失敗';
  byId('message').textContent = `${error.message}。請從專案根目錄啟動 HTTP 伺服器，再開啟 /dashboard/；不要直接雙擊 HTML。`;
});

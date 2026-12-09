import { createSimulation, hitTest } from '../iot/simulation.mjs';
import { createBridgeState, resolveBridgeUrl } from './bridge-state.mjs';

const byId = id => document.getElementById(id);
const surface = byId('surface');
const cursor = byId('cursor');
let buttons, examples, receiver, sessionId;
let sequence = 0;
let connected = true;
let playing = false;
let held = false;
let position = null;
let pressedId = null;
let generation = 0;
let commandNumber = 0;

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
  if (ledValue === null) {
    byId('led-label').textContent = 'LED 狀態未知';
  } else {
    byId('led-label').textContent = `模擬 LED 已${ledValue ? '開' : '關'}`;
  }
}

function draw() {
  cursor.hidden = !position;
  if (position) {
    cursor.style.left = `${position.x * 100}%`;
    cursor.style.top = `${position.y * 100}%`;
  }
  const hovered = position ? hitTest(buttons, position.x, position.y)?.id : null;
  for (const region of surface.querySelectorAll('.region')) {
    region.classList.toggle('hovered', region.dataset.id === hovered);
    region.classList.toggle('pressed', region.dataset.id === pressedId);
  }
  byId('coordinates').textContent = position ? `${position.x.toFixed(3)}, ${position.y.toFixed(3)}` : '—';
}

function updateBridgeControls() {
  const ready = mode === 'bridge' && wsConnected && mqttOnline;
  byId('play').disabled = mode === 'bridge' ? !ready || playing : !connected || playing;
  byId('lost').disabled = mode === 'bridge' ? !ready || playing : !connected || playing;
  byId('connection').disabled = mode === 'bridge' ? !wsConnected : false;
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
  held = false;
  position = null;
  pressedId = null;
  lastHoverSentAt = 0;
}

function newSession() {
  generation += 1;
  resetLocalPointer();
  receiver = createSimulation(buttons, 'desk-01', sessionId);
  byId('tracking').textContent = connected ? '尚未追蹤' : 'offline · 已取消按壓';
  byId('touch-state').textContent = '尚未收到按下';
  byId('report').textContent = '尚無本工作階段回報';
  renderLed(null);
  draw();
}

function receiveOffline(event) {
  const result = receiver.receive(event);
  if (!result.accepted) { log(`拒絕：${result.reason}`); return; }
  position = event.event === 'tracking_lost' ? null : { x: event.x, y: event.y };
  pressedId = result.pressedId;
  byId('tracking').textContent = event.event === 'tracking_lost' ? 'lost · 已取消按壓'
    : pressedId ? 'pressed · 按壓中' : 'hover · 已追蹤';
  if (event.event !== 'hover') log(`touch #${event.seq} ${event.event} · ${event.mode}${result.reason ? ` · ${result.reason}` : ''}`);
  if (event.event === 'touch_down') {
    byId('touch-state').textContent = result.action ? '已偵測按下（模擬）' : `按下未執行：${result.reason}`;
  }
  if (result.action) {
    // Internal mock command/ack only; shared command/state schema remains undecided.
    const commandId = `mock-${++commandNumber}`;
    const currentGeneration = generation;
    byId('report').textContent = `${commandId} · 等待模擬回報`;
    log(`command ${commandId} · ${result.action}（模擬）`);
    setTimeout(() => {
      if (mode !== 'offline' || !connected || generation !== currentGeneration) return;
      const on = result.action === 'led_on';
      renderLed(on);
      byId('report').textContent = `${commandId} · 模擬執行端已回報`;
      log(`state ${commandId} · LED ${on ? 'on' : 'off'}（模擬）`);
    }, 350); // Visible teaching delay, not a measured hardware/network latency.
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

function sendBridgeTouch(name, point = position) {
  if (!wsConnected || !mqttOnline) return;
  const lost = name === 'tracking_lost';
  if (lost && sequence === 0) return;
  if (!lost && !point) return;
  const now = performance.now();
  if (name === 'hover' && sequence > 0 && now - lastHoverSentAt < 50) return;
  if (name === 'hover') lastHoverSentAt = now;
  const event = {
    schema_version: 1,
    device_id: 'desk-01',
    session_id: sessionId,
    seq: ++sequence,
    timestamp_ms: Date.now(),
    source: 'simulated',
    mode: 'pinch',
    event: name,
    x: lost ? null : point.x,
    y: lost ? null : point.y,
    distance_mm: null,
    confidence: null,
  };
  sendBridge({ type: 'touch', event });
}

function emit(name, point = position) {
  if (mode === 'bridge') {
    sendBridgeTouch(name, point);
    return;
  }
  if (!connected) return;
  const lost = name === 'tracking_lost';
  if (!lost && !point) return;
  receiveOffline({
    schema_version: 1,
    device_id: 'desk-01',
    session_id: sessionId,
    seq: ++sequence,
    timestamp_ms: Date.now(),
    source: 'simulated',
    mode: 'pinch',
    event: name,
    x: lost ? null : point.x,
    y: lost ? null : point.y,
    distance_mm: null,
    confidence: null,
  });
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
      if (event.event === 'tracking_lost' || event.event === 'touch_up') pressedId = null;
      else if (event.event === 'touch_down') pressedId = msg.action?.button_id ?? null;
      byId('tracking').textContent = event.event === 'tracking_lost' ? 'lost · 已取消按壓'
        : pressedId ? 'pressed · 按壓中' : 'hover · 已追蹤';
      if (event.event !== 'hover') {
        log(`touch #${event.seq} ${event.event} · ${event.mode}${diag.reason ? ` · ${diag.reason}` : ''}`);
      }
      if (event.event === 'touch_down') {
        byId('touch-state').textContent = msg.action ? '已偵測按下（已送往 Node-RED）' : `按下未執行：${diag.reason}`;
      }
      draw();
    }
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
  byId('led-source').textContent = '僅瀏覽器內的模擬狀態';
  byId('status-caption').textContent = '未接 MQTT、Node-RED 或 GPIO。未做硬體實測；模擬回報不代表實體 LED 已亮滅。';
  byId('connection-state').textContent = '離線模擬 · 可操作';
  byId('message').textContent = '已切回離線模擬。請移入操作區，再在「LED 開」按下滑鼠左鍵。';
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
  byId('led-source').textContent = '來自本機模擬 LED 執行端回報（simulation）';
  byId('status-caption').textContent = `本機橋接 ${wsUrl}（127.0.0.1）；未做硬體實測，模擬回報不代表實體 LED 已亮滅。`;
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
    sendBridge({ type: 'reset' });
    byId('report').textContent = '尚無本工作階段回報';
    byId('message').textContent = '已連接本機 Node-RED：可用滑鼠操作、點「播放共用範例」，或先點「重設新一輪模擬」後在終端機跑 publish-events。';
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
  held = false;
  emit('tracking_lost');
}

async function start() {
  const responses = await Promise.all([fetch('../shared/buttons.json'), fetch('../shared/events.example.json')]);
  if (responses.some(response => !response.ok)) throw new Error('共用 JSON 載入失敗');
  const [config, fixtures] = await Promise.all(responses.map(response => response.json()));
  if (config.schema_version !== 1 || !Array.isArray(config.buttons) || config.buttons.length !== 3
      || !Array.isArray(fixtures) || fixtures.length === 0) throw new Error('共用資料格式不符');
  buttons = config.buttons; examples = fixtures;
  for (const button of buttons) {
    const region = document.createElement('div');
    region.className = `region${button.enabled ? '' : ' disabled'}`;
    region.dataset.id = button.id;
    Object.assign(region.style, {
      left: `${button.x_min * 100}%`, top: `${button.y_min * 100}%`,
      width: `${(button.x_max - button.x_min) * 100}%`, height: `${(button.y_max - button.y_min) * 100}%`,
    });
    const title = document.createElement('strong'); title.textContent = button.label;
    const note = document.createElement('small'); note.textContent = button.enabled ? '模擬操作' : '停用 · 等待硬體確認';
    region.append(title, note); surface.append(region);
  }
  newSession();
  byId('connection-state').textContent = '離線模擬 · 可操作';
  for (const id of ['play', 'lost', 'connection', 'bridge']) byId(id).disabled = false;
  byId('message').textContent = '請移入操作區，再在「LED 開」按下滑鼠左鍵；或點「連接本機 Node-RED」進入橋接模式。';

  surface.addEventListener('pointermove', event => {
    if (playing) return;
    if (mode === 'offline' && !connected) return;
    if (mode === 'bridge' && (!wsConnected || !mqttOnline)) return;
    const point = pointOf(event);
    if (!point) { loseTracking(); return; }
    // A held pointer returning after lost must be released before rearming.
    if (event.buttons && !held) return;
    emit('hover', point);
  });

  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || playing) return;
    if (mode === 'offline' && !connected) return;
    if (mode === 'bridge' && (!wsConnected || !mqttOnline)) return;
    event.preventDefault();
    const point = pointOf(event);
    if (!point) return;
    lastHoverSentAt = 0; // Ensure hover at press point is always sent immediately.
    emit('hover', point);
    held = true;
    emit('touch_down', point);
  });

  window.addEventListener('pointerup', event => {
    if (event.button !== 0 || playing || !held) return;
    held = false;
    emit('touch_up', pointOf(event) ?? position);
  });

  surface.addEventListener('pointerleave', () => {
    if (playing) return;
    if (mode === 'offline' ? connected : wsConnected && mqttOnline) loseTracking();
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
      byId('message').textContent = '已重設新一輪模擬：可直接滑鼠操作，或在終端機執行 publish-events。';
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
      sendBridge({ type: 'reset' });
      byId('message').textContent = '正在透過本機 Node-RED 播放 shared/events.example.json（模擬資料）。';
      await new Promise(resolve => setTimeout(resolve, 150));
      for (const fixture of examples) {
        if (mode !== 'bridge' || !wsConnected || !mqttOnline || generation !== currentGeneration) break;
        sendBridge({
          type: 'touch',
          event: { ...fixture, session_id: sessionId, seq: ++sequence, timestamp_ms: Date.now() },
        });
        await new Promise(resolve => setTimeout(resolve, 650));
      }
      playing = false;
      updateBridgeControls();
      if (mode === 'bridge') byId('message').textContent = '範例播放已結束；可繼續滑鼠操作或重設新一輪模擬。';
      return;
    }
    newSession();
    const offlineGen = generation;
    byId('message').textContent = '正在播放 shared/events.example.json（預錄模擬資料）。';
    for (const fixture of examples) {
      if (mode !== 'offline' || !connected || generation !== offlineGen) break;
      receiveOffline({ ...fixture, session_id: sessionId, seq: ++sequence });
      await new Promise(resolve => setTimeout(resolve, 650));
    }
    playing = false;
    updateBridgeControls();
    if (mode === 'offline') byId('message').textContent = '範例播放已結束；可回到滑鼠操作。';
  });
}

start().catch(error => {
  byId('connection-state').textContent = '載入失敗';
  byId('message').textContent = `${error.message}。請從專案根目錄啟動 HTTP 伺服器，再開啟 /dashboard/；不要直接雙擊 HTML。`;
});

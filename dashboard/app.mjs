import { createSimulation, hitTest } from '../iot/simulation.mjs';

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

function log(message) {
  const item = document.createElement('li');
  item.textContent = message;
  byId('log').prepend(item);
  while (byId('log').children.length > 12) byId('log').lastElementChild.remove();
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

function newSession() {
  generation += 1;
  sessionId = crypto.randomUUID();
  sequence = 0;
  receiver = createSimulation(buttons, 'desk-01', sessionId);
  held = false; position = null; pressedId = null;
  byId('tracking').textContent = connected ? '尚未追蹤' : 'offline · 已取消按壓';
  byId('touch-state').textContent = '尚未收到按下';
  byId('report').textContent = '尚無本工作階段回報';
  byId('led').classList.remove('on');
  byId('led-label').textContent = 'LED 狀態未知';
  draw();
}

function receive(event) {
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
      if (!connected || generation !== currentGeneration) return;
      const on = result.action === 'led_on';
      byId('led').classList.toggle('on', on);
      byId('led-label').textContent = `LED ${on ? '開' : '關'}（模擬）`;
      byId('report').textContent = `${commandId} · 模擬執行端已回報`;
      log(`state ${commandId} · LED ${on ? 'on' : 'off'}（模擬）`);
    }, 350); // Visible teaching delay, not a measured hardware/network latency.
  }
  draw();
}

function emit(name, point = position) {
  if (!connected) return;
  const lost = name === 'tracking_lost';
  if (!lost && !point) return;
  receive({ schema_version: 1, device_id: 'desk-01', session_id: sessionId,
    seq: ++sequence, timestamp_ms: Date.now(), source: 'simulated', mode: 'pinch',
    event: name, x: lost ? null : point.x, y: lost ? null : point.y,
    distance_mm: null, confidence: null });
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
    Object.assign(region.style, { left: `${button.x_min * 100}%`, top: `${button.y_min * 100}%`,
      width: `${(button.x_max - button.x_min) * 100}%`, height: `${(button.y_max - button.y_min) * 100}%` });
    const title = document.createElement('strong'); title.textContent = button.label;
    const note = document.createElement('small'); note.textContent = button.enabled ? '模擬操作' : '停用 · 等待硬體確認';
    region.append(title, note); surface.append(region);
  }
  newSession();
  byId('connection-state').textContent = '離線模擬 · 可操作';
  for (const id of ['play', 'lost', 'connection']) byId(id).disabled = false;
  byId('message').textContent = '請移入操作區，再在「LED 開」按下滑鼠左鍵。';

  surface.addEventListener('pointermove', event => {
    if (!connected || playing) return;
    const point = pointOf(event);
    if (!point) { loseTracking(); return; }
    // A held pointer returning after lost must be released before rearming.
    if (event.buttons && !held) return;
    emit('hover', point);
  });
  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !connected || playing) return;
    event.preventDefault();
    const point = pointOf(event);
    if (!point) return;
    emit('hover', point); held = true;
    emit('touch_down', point);
  });
  window.addEventListener('pointerup', event => {
    if (event.button !== 0 || playing || !held) return;
    held = false; emit('touch_up', pointOf(event) ?? position);
  });
  surface.addEventListener('pointerleave', () => { if (!playing && connected) loseTracking(); });
  surface.addEventListener('pointercancel', () => { if (!playing && connected) loseTracking(); });
  window.addEventListener('blur', () => { if (!playing && connected) loseTracking(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && !playing && connected) loseTracking(); });
  byId('lost').addEventListener('click', loseTracking);
  byId('connection').addEventListener('click', () => {
    connected = !connected;
    newSession();
    byId('connection-state').textContent = connected ? '離線模擬 · 可操作' : 'offline · 模擬已暫停';
    byId('connection').textContent = connected ? '暫停模擬連線' : '恢復模擬連線';
    byId('play').disabled = !connected;
    byId('lost').disabled = !connected;
    log(connected ? '模擬恢復：新 session，不重播舊事件' : '模擬中斷：清除按壓及待回報');
  });
  byId('play').addEventListener('click', async () => {
    playing = true; newSession();
    const currentGeneration = generation;
    for (const id of ['play', 'lost']) byId(id).disabled = true;
    byId('message').textContent = '正在播放 shared/events.example.json（預錄模擬資料）。';
    for (const fixture of examples) {
      if (!connected || generation !== currentGeneration) break;
      receive({ ...fixture, session_id: sessionId, seq: ++sequence });
      await new Promise(resolve => setTimeout(resolve, 650));
    }
    playing = false;
    for (const id of ['play', 'lost']) byId(id).disabled = !connected;
    byId('message').textContent = '範例播放已結束；可回到滑鼠操作。';
  });
}

start().catch(error => {
  byId('connection-state').textContent = '載入失敗';
  byId('message').textContent = `${error.message}。請從專案根目錄啟動 HTTP 伺服器，再開啟 /dashboard/；不要直接雙擊 HTML。`;
});

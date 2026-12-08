// Automated 7-check verifier for v1 3-step session handshake + Node-RED v1 flow + v1-device.
import mqtt from 'mqtt';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const host = process.env.MQTT_HOST ?? '127.0.0.1';
const port = Number(process.env.MQTT_PORT ?? 1883);
const deviceId = process.env.GHOSTTOUCH_DEVICE_ID ?? 'desk-01';
const prefix = `ghosttouch/v1/${deviceId}`;

let client;
let passed = 0;

async function run() {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('僅接受 loopback MQTT_HOST');
  const url = `mqtt://${host === '::1' ? '[::1]' : host}:${port}`;
  client = await mqtt.connectAsync(url, {
    clientId: `mb-v1-check-${randomUUID()}`, clean: true, reconnectPeriod: 0,
    connectTimeout: 3000, queueQoSZero: false,
  }, false);

  const inbox = [];
  client.on('message', (topic, payload, packet) => {
    if (packet.retain) return;
    try { inbox.push({ topic, data: JSON.parse(payload.toString()) }); }
    catch { /* ignore malformed */ }
  });

  await client.subscribeAsync([`${prefix}/session/ready`, `${prefix}/command`, `${prefix}/state`], { qos: 1 });
  const pub = (subtopic, obj) => client.publishAsync(`${prefix}/${subtopic}`, JSON.stringify(obj), { qos: 1, retain: false });

  async function waitMsg(mark, predicate, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = inbox.slice(mark).find(predicate);
      if (found) return found;
      await delay(50);
    }
    return null;
  }

  const pass = text => { passed++; console.log(`PASS ${passed}/7: ${text}`); };

  // 1. Un-handshaked touch_down must not produce command
  let mark = inbox.length;
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: `unhandshaked-${randomUUID()}`,
    seq: 1, timestamp_ms: 0, source: 'vision', mode: 'surface_touch', event: 'touch_down',
    x: 0.2, y: 0.5, distance_mm: 2.0, confidence: 0.9,
  });
  assert.equal(await waitMsg(mark, m => m.topic === `${prefix}/command`, 400), null, '未握手觸控不應產生命令');
  pass('未握手觸控被拒收，沒有產生設備命令');

  // 2. Simulated hello must be rejected in default hardware-safe mode (no ready reply)
  mark = inbox.length;
  const simSession = `sim-blocked-${randomUUID()}`;
  await pub('session/hello', {
    schema_version: 1, device_id: deviceId, session_id: simSession,
    source: 'simulated', mode: 'pinch', timestamp_ms: Date.now(),
  });
  assert.equal(await waitMsg(mark, m => m.topic === `${prefix}/session/ready` && m.data.session_id === simSession, 400), null,
    '預設模式應拒絕 source=simulated 握手');
  pass('預設硬體安全模式拒絕 source=simulated 握手');

  // 3. Valid 3-step vision handshake (using timestamp_ms=0 to prove zero cross-machine clock assumption)
  const s1 = `vision-s1-${randomUUID()}`;
  mark = inbox.length;
  await pub('session/hello', {
    schema_version: 1, device_id: deviceId, session_id: s1,
    source: 'vision', mode: 'surface_touch', timestamp_ms: 0,
  });
  const ready1 = await waitMsg(mark, m => m.topic === `${prefix}/session/ready` && m.data.session_id === s1, 2000);
  assert.ok(ready1, '未收到 session/ready；請確認 Node-RED 已部署「B｜正式 v1 Session 握手與映射」');
  await pub('session/ack', {
    schema_version: 1, device_id: deviceId, session_id: s1,
    source: 'vision', handshake_nonce: ready1.data.handshake_nonce, timestamp_ms: 0,
  });
  await delay(150);
  pass('完成三步握手 hello → ready(nonce) → ack（不依賴跨機時鐘同步）');

  // 4. Wrong nonce ack for a stray hello must not break active s1
  const stray = `vision-stray-${randomUUID()}`;
  mark = inbox.length;
  await pub('session/hello', {
    schema_version: 1, device_id: deviceId, session_id: stray,
    source: 'vision', mode: 'surface_touch', timestamp_ms: 0,
  });
  assert.ok(await waitMsg(mark, m => m.topic === `${prefix}/session/ready` && m.data.session_id === stray, 2000));
  await pub('session/ack', {
    schema_version: 1, device_id: deviceId, session_id: stray,
    source: 'vision', handshake_nonce: 'wrong-nonce', timestamp_ms: 0,
  });
  await delay(150);
  pass('錯誤 nonce 的 ack 不會中斷現行有效 session');

  // 5. LED ON via hover + touch_down on s1
  mark = inbox.length;
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: s1, seq: 1, timestamp_ms: 0,
    source: 'vision', mode: 'surface_touch', event: 'hover', x: 0.2, y: 0.5, distance_mm: 25.0, confidence: 0.9,
  });
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: s1, seq: 2, timestamp_ms: 0,
    source: 'vision', mode: 'surface_touch', event: 'touch_down', x: 0.2, y: 0.5, distance_mm: 2.0, confidence: 0.9,
  });
  const onState = await waitMsg(mark, m => m.topic === `${prefix}/state` && m.data.session_id === s1 && m.data.result === 'applied', 2500);
  assert.ok(onState, '未收到 LED 開 applied 回報；請確認 v1-device 已啟動');
  assert.equal(onState.data.reported_state.led, true);
  assert.equal(onState.data.source, 'vision');
  pass('LED 開：收到 v1 applied / led=true / source=vision（軟體模擬驅動）');

  // 6. LED OFF via touch_up + hover + touch_down on s1
  mark = inbox.length;
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: s1, seq: 3, timestamp_ms: 0,
    source: 'vision', mode: 'surface_touch', event: 'touch_up', x: 0.2, y: 0.5, distance_mm: 20.0, confidence: 0.9,
  });
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: s1, seq: 4, timestamp_ms: 0,
    source: 'vision', mode: 'surface_touch', event: 'hover', x: 0.5, y: 0.5, distance_mm: 20.0, confidence: 0.9,
  });
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: s1, seq: 5, timestamp_ms: 0,
    source: 'vision', mode: 'surface_touch', event: 'touch_down', x: 0.5, y: 0.5, distance_mm: 2.0, confidence: 0.9,
  });
  const offState = await waitMsg(mark, m => m.topic === `${prefix}/state` && m.data.session_id === s1 && m.data.result === 'applied' && m.data.reported_state.led === false, 2500);
  assert.ok(offState, '未收到 LED 關 applied 回報');
  pass('LED 關：收到 v1 applied / led=false / source=vision');

  // 7. New session handshake retires s1 -> replaying s1 touch_down produces NO command
  const s2 = `vision-s2-${randomUUID()}`;
  mark = inbox.length;
  await pub('session/hello', {
    schema_version: 1, device_id: deviceId, session_id: s2,
    source: 'vision', mode: 'surface_touch', timestamp_ms: 0,
  });
  const ready2 = await waitMsg(mark, m => m.topic === `${prefix}/session/ready` && m.data.session_id === s2, 2000);
  assert.ok(ready2);
  await pub('session/ack', {
    schema_version: 1, device_id: deviceId, session_id: s2,
    source: 'vision', handshake_nonce: ready2.data.handshake_nonce, timestamp_ms: 0,
  });
  await delay(150);
  mark = inbox.length;
  await pub('touch', {
    schema_version: 1, device_id: deviceId, session_id: s1, seq: 6, timestamp_ms: 0,
    source: 'vision', mode: 'surface_touch', event: 'touch_down', x: 0.2, y: 0.5, distance_mm: 2.0, confidence: 0.9,
  });
  assert.equal(await waitMsg(mark, m => m.topic === `${prefix}/command`, 400), null, '已退役舊 session 不應產生新命令');
  pass('新 session 啟用後退役舊 session，重播舊 session 觸控被拒收');

  console.log('PASS: 7/7 v1 session handshake checks. 軟體模擬驗證通過，未做硬體實測。');
}

try {
  await run();
} catch (err) {
  console.error(`FAIL: ${passed}/7 completed; ${err.message}`);
  process.exitCode = 1;
} finally {
  if (client) await client.endAsync(true);
}

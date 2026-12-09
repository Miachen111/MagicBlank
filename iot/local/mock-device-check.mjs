import mqtt from 'mqtt';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertPair, readLocalDeviceConfig } from './device-contract.mjs';

let client;
let watchdog;
let waiter = null;
let passed = 0;
const replyTimeoutMs = 2000;

async function run() {
  const config = readLocalDeviceConfig();
  client = await mqtt.connectAsync(config.url, {
    clientId: `mb-device-check-${randomUUID()}`, clean: true, reconnectPeriod: 0,
    connectTimeout: 3000, queueQoSZero: false,
  }, false);
  client.on('error', error => waiter?.reject(error));
  client.on('close', () => waiter?.reject(new Error('等待回報時 Broker 連線中斷')));
  client.on('message', (topic, payload, packet) => {
    if (!waiter || topic !== config.stateTopic || packet.retain) return;
    let state;
    try { state = JSON.parse(payload.toString()); } catch { return; }
    if (!state || typeof state !== 'object' || Array.isArray(state)) return;
    const command = waiter.command;
    if (state.command_id !== command.command_id || state.device_id !== command.device_id
        || state.session_id !== command.session_id || state.source !== command.source) return;
    try { assertPair(command, state); waiter.resolve(state); }
    catch (error) { waiter.reject(error); }
  });
  const grants = await client.subscribeAsync(config.stateTopic, { qos: 1 });
  assert.ok(grants.length && grants.every(grant => grant.qos === 1), 'state 訂閱未成功');
  let triggerSeq = Date.now(); // Unique practice sequences; not sourced from camera events.
  const command = (value, extra = {}) => ({ schema_version: 1, command_id: `cmd-${randomUUID()}`,
    device_id: config.deviceId, session_id: config.sessionId, trigger_seq: ++triggerSeq,
    source: 'simulated', device: 'led', action: 'set', value, timestamp_ms: Date.now(), ...extra });
  async function exchange(request) {
    let timer;
    const response = new Promise((resolve, reject) => {
      waiter = { command: request, resolve, reject };
      timer = setTimeout(() => reject(new Error(`回報逾時：${replyTimeoutMs} ms 內沒有匹配回報；請確認模擬執行端顯示 READY`)), replyTimeoutMs);
    });
    try {
      const [, state] = await Promise.all([
        client.publishAsync(config.commandTopic, JSON.stringify(request), { qos: 1, retain: false }), response,
      ]);
      return state;
    } finally { clearTimeout(timer); waiter = null; }
  }
  const pass = message => { passed++; console.log(`PASS ${passed}/5: ${message}`); };
  const on = command(true);
  const onState = await exchange(on);
  assert.equal(onState.result, 'applied', `LED 開未套用：${onState.result} / ${onState.error}`);
  assert.equal(onState.reported_state.led, true, 'LED 開回報值錯誤');
  pass('LED 開：收到相同 command_id 的 applied / led=true / simulation');
  const offState = await exchange(command(false));
  assert.equal(offState.result, 'applied', `LED 關未套用：${offState.result} / ${offState.error}`);
  assert.equal(offState.reported_state.led, false, 'LED 關回報值錯誤');
  pass('LED 關：收到相同 command_id 的 applied / led=false / simulation');
  assert.deepEqual(await exchange(on), onState);
  pass('重送同一命令：回覆原結果（包含原 timestamp），沒有建立新命令');
  const conflict = await exchange({ ...on, value: false });
  assert.equal(conflict.result, 'rejected'); assert.equal(conflict.error, 'COMMAND_ID_CONFLICT');
  assert.equal(conflict.reported_state.led, false);
  pass('相同 ID 換內容：COMMAND_ID_CONFLICT，LED 維持關');
  const wrongSession = await exchange(command(true, { session_id: `other-${randomUUID()}` }));
  assert.equal(wrongSession.result, 'rejected'); assert.equal(wrongSession.error, 'SESSION_NOT_READY');
  assert.equal(wrongSession.reported_state.led, false);
  pass('錯誤 session：SESSION_NOT_READY，LED 維持關');
  console.log('PASS: 5/5 mock-device checks. 模擬命令／回報驗收通過，未做硬體實測。');
}

try {
  await Promise.race([run(), new Promise((_, reject) => {
    watchdog = setTimeout(() => reject(new Error('驗收超過 15 秒')), 15000);
  })]);
} catch (error) {
  console.error(`FAIL: ${passed}/5 completed; ${error.message}`);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  if (client) await client.endAsync(true);
}

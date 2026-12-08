import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertCommand, assertPair, readLocalDeviceConfig } from './device-contract.mjs';
import { createMockLed } from './mock-led.mjs';

const document = JSON.parse(readFileSync(new URL('../../shared/device-messages.draft.example.json', import.meta.url), 'utf8'));
const base = document.cases[0].command;
const request = (extra = {}) => ({ ...base, timestamp_ms: 10000, ...extra });
const device = extra => createMockLed({ deviceId: base.device_id, sessionId: base.session_id, now: () => 10000, ...extra });

test('JavaScript 接受與 Python 檢查器相同的四組草案範例', () => {
  for (const sample of document.cases) assertPair(sample.command, sample.state);
});

test('LED 開／關及重送：保留原回報，執行次數不增加，關閉後不被舊命令改回開', () => {
  let clock = 10000;
  const led = device({ now: () => clock });
  const on = request();
  const first = led.receive(on).state;
  clock++;
  led.receive(request({ command_id: 'off', trigger_seq: 6, value: false, timestamp_ms: clock }));
  clock++;
  const duplicate = led.receive(Object.fromEntries(Object.entries(on).reverse()));
  assert.deepEqual(duplicate.state, first);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.executed, false);
  assert.deepEqual(led.snapshot(), { led: false, executions: 2, cachedCommands: 2 });
  duplicate.state.reported_state.led = false;
  assert.equal(led.receive(on).state.reported_state.led, true);
});

test('相同命令 ID 換內容與相同觸控另建 ID 都拒絕', () => {
  const led = device();
  led.receive(request());
  assert.equal(led.receive(request({ value: false })).state.error, 'COMMAND_ID_CONFLICT');
  assert.equal(led.receive(request({ command_id: 'new-id' })).state.error, 'TRIGGER_ALREADY_USED');
  assert.equal(led.snapshot().executions, 1);
});

test('錯 session、過期／未來時間、retained 與無效來源都不執行', () => {
  for (const [changes, metadata, expectedError] of [
    [{ session_id: 'other' }, {}, 'SESSION_NOT_READY'],
    [{ timestamp_ms: 4000 }, {}, 'COMMAND_EXPIRED'],
    [{ timestamp_ms: 11001 }, {}, 'COMMAND_TIME_INVALID'],
    [{}, { retain: true }, null], [{ source: 'vision' }, {}, null],
  ]) {
    const led = device();
    const output = led.receive(request(changes), metadata);
    assert.equal(output.state?.error ?? null, expectedError);
    assert.equal(led.snapshot().executions, 0);
  }
});

test('本機時間檢查允許小幅未來偏差，但不放寬過期限制', () => {
  assert.equal(device().receive(request({ timestamp_ms: 10001 })).state.result, 'applied');
  assert.equal(device().receive(request({ timestamp_ms: 11000 })).state.result, 'applied');
  assert.equal(device().receive(request({ timestamp_ms: 11001 })).state.error, 'COMMAND_TIME_INVALID');
  assert.equal(device().receive(request({ timestamp_ms: 4999 })).state.error, 'COMMAND_EXPIRED');
});

test('快取滿時拒絕新命令，舊 ID 仍可回覆快取且不重做', () => {
  const led = device({ maxCommands: 1 });
  led.receive(request());
  const rejected = led.receive(request({ command_id: 'other', trigger_seq: 6, value: false }));
  assert.equal(rejected.state.error, 'CACHE_FULL');
  assert.equal(led.receive(request()).duplicate, true);
  assert.deepEqual(led.snapshot(), { led: true, executions: 1, cachedCommands: 1 });
});

test('注入模擬失敗時回報 failed，不增加成功執行次數', () => {
  const led = device({ simulateFailure: true });
  const failed = led.receive(request()).state;
  assert.equal(failed.result, 'failed');
  assert.equal(failed.error, 'SIMULATED_FAILURE');
  assert.equal(failed.reported_state.led, false);
  assertPair(request(), failed);
  assert.equal(led.snapshot().executions, 0);
});

test('拒絕不合法布林值、非模擬來源與對不上的回報', () => {
  for (const extra of [{ value: 1 }, { value: 'true' }, { source: 'vision' }, { trigger_seq: true }]) {
    assert.throws(() => assertCommand(request(extra)));
  }
  assert.throws(() => assertPair(base, { ...document.cases[0].state, command_id: 'wrong' }));
});

test('設定僅允許本機 Broker，避免 topic 萬用字元與空 session', () => {
  assert.equal(readLocalDeviceConfig({}).commandTopic, 'ghosttouch/test/desk-01/command');
  for (const env of [{ MQTT_HOST: 'example.com' }, { MQTT_PORT: '0' },
    { GHOSTTOUCH_DEVICE_ID: '+' }, { GHOSTTOUCH_MOCK_SESSION_ID: '' }]) {
    assert.throws(() => readLocalDeviceConfig(env));
  }
});

test('明確啟用跟隨模式時可接新模擬 session，但不能再切回舊 session', () => {
  const led = device({ followSimulatedSessions: true });
  assert.equal(led.receive(request()).state.result, 'applied');
  const next = request({ command_id: 'off-next', session_id: 'next-session', value: false });
  assert.equal(led.receive(next).state.result, 'applied');
  assert.equal(led.receive(request()).state.error, 'SESSION_NOT_READY');
  assert.equal(led.receive(request({ command_id: 'replay-new-id', trigger_seq: 6 })).state.error, 'SESSION_NOT_READY');
  assert.equal(led.snapshot().led, false);
  assert.equal(led.snapshot().executions, 2);
});

test('過期或錯格式的新 session 不會結束目前 session', () => {
  const led = device({ followSimulatedSessions: true });
  led.receive(request());
  assert.equal(led.receive(request({ command_id: 'expired-next', session_id: 'next', timestamp_ms: 0 })).state.error, 'COMMAND_EXPIRED');
  assert.equal(led.receive(request({ command_id: 'valid-current', trigger_seq: 6, value: false })).state.result, 'applied');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeState, resolveBridgeUrl } from './bridge-state.mjs';

const makeCommand = (extra = {}) => ({
  schema_version: 1,
  command_id: 'cmd-1',
  device_id: 'desk-01',
  session_id: 'sess-1',
  trigger_seq: 2,
  source: 'simulated',
  device: 'led',
  action: 'set',
  value: true,
  timestamp_ms: 10000,
  ...extra,
});

const makeState = (extra = {}) => ({
  schema_version: 1,
  command_id: 'cmd-1',
  device_id: 'desk-01',
  session_id: 'sess-1',
  source: 'simulated',
  result: 'applied',
  reported_state: { led: true },
  observation: 'simulation',
  error: null,
  timestamp_ms: 10001,
  ...extra,
});

test('pending 期間不改 LED，核對身分後 applied 才更新模擬 LED 狀態', () => {
  let clock = 0;
  const judge = createBridgeState({ now: () => clock });
  const waiting = judge.onCommand(makeCommand());
  assert.equal(waiting.verdict, 'WAIT');
  assert.equal(judge.snapshot().led, null);

  // Wrong identity must be ignored while staying pending
  assert.equal(judge.onState(makeState({ command_id: 'other' })).accepted, false);
  assert.equal(judge.onState(makeState({ session_id: 'other' })).accepted, false);
  assert.equal(judge.onState(makeState({ source: 'vision' })).accepted, false);
  assert.equal(judge.snapshot().pendingId, 'cmd-1');

  const ok = judge.onState(makeState());
  assert.equal(ok.verdict, 'PASS');
  assert.equal(ok.led, true);
  assert.equal(judge.snapshot().pendingId, null);
});

test('rejected 與 failed 顯示錯誤代碼並保留未知 null，不接受非法 timeout result', () => {
  const first = createBridgeState({ now: () => 0 });
  first.onCommand(makeCommand());
  const rejected = first.onState(makeState({ result: 'rejected', reported_state: { led: null }, error: 'SESSION_NOT_READY' }));
  assert.equal(rejected.verdict, 'FAIL');
  assert.equal(rejected.led, null);
  assert.match(rejected.reportText, /SESSION_NOT_READY/);

  const second = createBridgeState({ now: () => 0 });
  second.onCommand(makeCommand());
  const invalid = second.onState(makeState({ result: 'timeout', reported_state: { led: null }, error: 'TIMEOUT' }));
  assert.equal(invalid.verdict, 'FAIL');
  assert.equal(invalid.led, null);
});

test('2000 ms 逾時顯示狀態未知，遲到回報與舊歷史回報皆不可覆寫狀態', () => {
  let clock = 0;
  const judge = createBridgeState({ now: () => clock });
  judge.onCommand(makeCommand());
  clock = 1999;
  assert.equal(judge.sweep(), null);
  clock = 2000;
  const expired = judge.sweep();
  assert.equal(expired.timedOut, true);
  assert.equal(expired.led, null);
  assert.match(expired.reportText, /回報逾時/);

  // Late reply after timeout must not flip LED to true
  assert.equal(judge.onState(makeState()).accepted, false);
  assert.equal(judge.snapshot().led, null);

  // Newer off command cannot be overwritten by an older on reply
  const offCmd = makeCommand({ command_id: 'cmd-2', value: false, trigger_seq: 5 });
  judge.onCommand(offCmd);
  judge.onState(makeState({ command_id: 'cmd-2', reported_state: { led: false } }));
  assert.equal(judge.snapshot().led, false);
  assert.equal(judge.onState(makeState()).accepted, false);
  assert.equal(judge.snapshot().led, false);
});

test('resolveBridgeUrl 僅允許本機 loopback 與有效埠號', () => {
  assert.equal(resolveBridgeUrl(''), 'ws://127.0.0.1:1880/ws/magicblank');
  assert.equal(resolveBridgeUrl('?wsPort=1882'), 'ws://127.0.0.1:1882/ws/magicblank');
  assert.throws(() => resolveBridgeUrl('?wsPort=80'));
  assert.throws(() => resolveBridgeUrl('?wsPort=abc'));
});

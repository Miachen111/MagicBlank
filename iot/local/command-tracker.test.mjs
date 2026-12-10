import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommandTracker } from './command-tracker.mjs';
import { createMockLed } from './mock-led.mjs';

const mapped = extra => ({ source: 'simulated', device_id: 'desk-01', session_id: 'session-a', seq: 2,
  button_id: 'led_on', action: 'led_on', executed: false, ...extra });
function fixture() {
  let clock = 0;
  let ids = 0;
  const tracker = createCommandTracker({ monotonicNow: () => clock, timestampNow: () => 10000, newId: () => String(++ids) });
  tracker.connectionChanged(true);
  const device = createMockLed({ deviceId: 'desk-01', sessionId: 'session-a', now: () => 10000 });
  return { tracker, device, setClock: value => { clock = value; } };
}

test('映射產生命令，只有匹配的 applied 回報才顯示 PASS', () => {
  const { tracker, device } = fixture();
  const sent = tracker.submit(mapped());
  assert.equal(sent.verdict, 'WAIT');
  assert.equal(sent.command.trigger_seq, 2);
  assert.equal(sent.command.value, true);
  assert.equal(tracker.snapshot().led, null);
  const state = device.receive(sent.command).state;
  assert.equal(tracker.receive({ ...state, session_id: 'other' }), null);
  assert.equal(tracker.receive({ ...state, command_id: 'other' }), null);
  assert.equal(tracker.receive(state, { retain: true }), null);
  assert.equal(tracker.receive(state).verdict, 'PASS');
  assert.equal(tracker.snapshot().led, true);
});

test('同一觸控不建立第二個命令；舊回報不覆蓋最新 LED 關狀態', () => {
  const { tracker, device } = fixture();
  const on = tracker.submit(mapped()).command;
  const onState = device.receive(on).state;
  tracker.receive(onState);
  assert.equal(tracker.submit(mapped()), null);
  const off = tracker.submit(mapped({ seq: 6, button_id: 'led_off', action: 'led_off' })).command;
  assert.equal(tracker.receive(device.receive(off).state).verdict, 'PASS');
  assert.equal(tracker.receive(onState), null);
  assert.equal(tracker.snapshot().led, false);
});

test('逾時顯示 FAIL，遲到回報不把狀態改成成功', () => {
  const { tracker, device, setClock } = fixture();
  const command = tracker.submit(mapped()).command;
  setClock(1999); assert.equal(tracker.sweep(), null);
  setClock(2000); assert.equal(tracker.sweep().verdict, 'FAIL');
  assert.equal(tracker.receive(device.receive(command).state), null);
  assert.equal(tracker.snapshot().led, null);
});

test('斷線與新一輪取消待回報，不接受舊回報', () => {
  const { tracker, device } = fixture();
  const command = tracker.submit(mapped()).command;
  tracker.connectionChanged(false);
  assert.equal(tracker.reset().verdict, 'FAIL');
  assert.equal(tracker.receive(device.receive(command).state), null);
  assert.equal(tracker.submit(mapped({ seq: 6 })).command, null);
  tracker.connectionChanged(true);
  const next = tracker.submit(mapped({ seq: 6 })).command;
  assert.equal(tracker.reset().verdict, 'INFO');
  assert.equal(tracker.receive(device.receive(next).state), null);
});

test('回報拒絕、回報值錯誤與無效映射都顯示 FAIL', () => {
  const first = fixture();
  const command = first.tracker.submit(mapped()).command;
  const state = first.device.receive(command).state;
  assert.equal(first.tracker.receive({ ...state, result: 'rejected', error: 'SESSION_NOT_READY' }).verdict, 'FAIL');
  const second = fixture();
  const request = second.tracker.submit(mapped()).command;
  const wrong = second.device.receive(request).state;
  wrong.reported_state.led = false;
  assert.equal(second.tracker.receive(wrong).verdict, 'FAIL');
  assert.equal(fixture().tracker.submit(mapped({ source: 'vision' })).verdict, 'FAIL');
});

test('支援 v2 light_toggle 映射轉送 d1 模擬 LED 切換命令', () => {
  const { tracker, device } = fixture();
  const toggle1 = tracker.submit({
    source: 'simulated', device_id: 'desk-01', session_id: 'session-a', seq: 2,
    zone: 'left', press_id: 1, action: 'light_toggle', executed: false,
  });
  assert.equal(toggle1.verdict, 'WAIT');
  assert.equal(toggle1.command.value, true);
  assert.equal(tracker.receive(device.receive(toggle1.command).state).verdict, 'PASS');
  assert.equal(tracker.snapshot().led, true);

  const toggle2 = tracker.submit({
    source: 'simulated', device_id: 'desk-01', session_id: 'session-a', seq: 4,
    zone: 'left', press_id: 2, action: 'light_toggle', executed: false,
  });
  assert.equal(toggle2.command.value, false);
  assert.equal(tracker.receive(device.receive(toggle2.command).state).verdict, 'PASS');
  assert.equal(tracker.snapshot().led, false);
});

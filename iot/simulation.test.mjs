import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSimulation, hitTest, validateSimulatedEvent } from './simulation.mjs';

const { buttons } = JSON.parse(readFileSync(new URL('../shared/buttons.json', import.meta.url), 'utf8'));
const fixtures = JSON.parse(readFileSync(new URL('../shared/events.example.json', import.meta.url), 'utf8'));
const makeEvent = (seq, event = 'hover', overrides = {}) => ({
  ...fixtures[0], session_id: 'test-session', mode: 'pinch', distance_mm: null,
  seq, event, ...overrides,
});
const makeReceiver = () => createSimulation(buttons, 'desk-01', 'test-session');

test('共用範例可驗證，四事件只產生一次 LED 開', () => {
  const receiver = createSimulation(buttons, 'desk-01', fixtures[0].session_id);
  assert.ok(fixtures.every(validateSimulatedEvent));
  assert.deepEqual(fixtures.map(event => receiver.receive(event).action), [null, 'led_on', null, null]);
});

test('半開邊界、區外與停用 Servo 不產生動作', () => {
  assert.equal(hitTest(buttons, 0.30, 0.5), null);
  assert.equal(hitTest(buttons, 1, 0.5), null);
  assert.equal(hitTest(buttons, 0.375, 0.5).id, 'led_off');
  for (const x of [0.30, 1, 0.8]) {
    const receiver = makeReceiver();
    receiver.receive(makeEvent(1));
    assert.equal(receiver.receive(makeEvent(2, 'touch_down', { x })).action, null);
  }
});

test('重送、新序號重複 down、按住跨區都不重複動作', () => {
  const receiver = makeReceiver();
  receiver.receive(makeEvent(1));
  const down = makeEvent(2, 'touch_down');
  assert.equal(receiver.receive(down).action, 'led_on');
  assert.equal(receiver.receive(down).accepted, false);
  receiver.receive(makeEvent(3, 'hover', { x: 0.5 }));
  assert.equal(receiver.receive(makeEvent(4, 'touch_down', { x: 0.5 })).action, null);
  receiver.receive(makeEvent(5, 'touch_up'));
  assert.equal(receiver.receive(makeEvent(6, 'touch_down', { x: 0.5 })).action, 'led_off');
});

test('lost 取消按壓，直接 down 無效，重新建立 hover 後才可操作', () => {
  const receiver = makeReceiver();
  receiver.receive(makeEvent(1));
  receiver.receive(makeEvent(2, 'touch_down'));
  const lost = receiver.receive(makeEvent(3, 'tracking_lost', { x: null, y: null }));
  assert.equal(lost.pressedId, null);
  assert.equal(lost.action, null);
  assert.equal(receiver.receive(makeEvent(4, 'touch_down')).action, null);
  receiver.receive(makeEvent(5));
  assert.equal(receiver.receive(makeEvent(6, 'touch_down')).action, 'led_on');
});

test('舊 session、錯 device、倒序事件均拒收', () => {
  const receiver = makeReceiver();
  receiver.receive(makeEvent(2));
  for (const event of [makeEvent(1, 'touch_down'),
    makeEvent(3, 'touch_down', { session_id: 'old-session' }),
    makeEvent(3, 'touch_down', { device_id: 'other-desk' })]) {
    assert.equal(receiver.receive(event).accepted, false);
  }
});

test('模式切換與新接收端都須重新建立追蹤', () => {
  const receiver = makeReceiver();
  receiver.receive(makeEvent(1));
  receiver.receive(makeEvent(2, 'touch_down'));
  const changed = receiver.receive(makeEvent(3, 'touch_down', { mode: 'surface_touch', distance_mm: 2 }));
  assert.equal(changed.action, null);
  assert.equal(changed.pressedId, null);
  assert.equal(makeReceiver().receive(makeEvent(1, 'touch_down')).action, null);
});

test('錯版、真實來源、無效深度／座標／lost 資料拒收', () => {
  for (const changes of [{ schema_version: 2 }, { source: 'vision' }, { x: NaN },
    { x: -0.1 }, { y: 1.1 }, { confidence: 2 }, { seq: true },
    { mode: 'surface_touch', distance_mm: null }, { distance_mm: Infinity },
    { event: 'tracking_lost', x: null, y: null, confidence: 0.9 }]) {
    assert.equal(validateSimulatedEvent(makeEvent(1, 'touch_down', changes)), false);
  }
});

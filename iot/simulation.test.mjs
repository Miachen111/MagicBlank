import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assertButtonsConfig,
  assertTouchEventV2,
  createSimulation,
  validateButtonsConfig,
  validateEventSequence,
  validateSimulatedEvent,
  validateTouchEvent,
} from './simulation.mjs';

const buttonConfig = JSON.parse(readFileSync(new URL('../shared/buttons.json', import.meta.url), 'utf8'));
const { buttons } = buttonConfig;
const fixtures = JSON.parse(readFileSync(new URL('../shared/events.example.json', import.meta.url), 'utf8'));
const [HOVER, DOWN, UP, DOWN_RIGHT, LOST] = fixtures;

const changed = (base, fields = {}) => ({ ...structuredClone(base), ...fields });
const makeEvent = (seq, event = 'hover', overrides = {}) => ({
  ...HOVER,
  session_id: 'test-session',
  mode: 'pinch',
  height_px: null,
  seq,
  event,
  zone: event === 'touch_down' || event === 'touch_up' ? 'left' : null,
  press_id: event === 'touch_down' || event === 'touch_up' ? 1 : null,
  x: event === 'tracking_lost' ? null : 0.46,
  y: event === 'tracking_lost' ? null : 0.20,
  ...overrides,
});

test('共用 v2 範例可驗證，且五筆事件依規則執行（左鍵 light_toggle、右鍵被 lost 取消）', () => {
  assert.ok(validateButtonsConfig(buttonConfig));
  assert.ok(fixtures.every(validateSimulatedEvent));
  assert.doesNotThrow(() => validateEventSequence(fixtures));

  const receiver = createSimulation(buttons, 'desk-01', fixtures[0].session_id, { monotonicNow: () => 0 });
  const actions = fixtures.map(event => receiver.receive(event).action);
  assert.deepEqual(actions, [null, 'light_toggle', null, null, null]);
  assert.equal(receiver.snapshot().pressedZone, null);
});

test('與 tools/test_contract.py 一致的 14 種事件拒收案例與負 height_px 接受', () => {
  const v1Style = changed(DOWN, { distance_mm: 2.0 });
  delete v1Style.height_px;

  const rejected = {
    'v1 version': changed(DOWN, { schema_version: 1 }),
    'v1 fields (distance_mm)': v1Style,
    'extra field': changed(DOWN, { extra: 1 }),
    'touch_down without zone': changed(DOWN, { zone: null }),
    'unknown zone': changed(DOWN, { zone: 'center' }),
    'touch_down without press_id': changed(DOWN, { press_id: null }),
    'hover with zone': changed(HOVER, { zone: 'left' }),
    'hover with press_id': changed(HOVER, { press_id: 1 }),
    'lost with zone': changed(LOST, { zone: 'right' }),
    'lost with coordinates': changed(LOST, { x: 0.5, y: 0.5 }),
    'lost with height': changed(LOST, { height_px: 3.0 }),
    'coordinate out of range': changed(HOVER, { x: 1.2 }),
    'non-finite height': changed(DOWN, { height_px: Number.NaN }),
    'boolean press_id': changed(DOWN, { press_id: true }),
  };

  for (const [name, event] of Object.entries(rejected)) {
    assert.equal(validateTouchEvent(event), false, `應拒收：${name}`);
    assert.equal(validateSimulatedEvent(event), false, `模擬器應拒收：${name}`);
    assert.throws(() => assertTouchEventV2(event), `assertTouchEventV2 應拒收：${name}`);
  }

  // 碰桌時可為小負值；surface_touch 允許 height_px=null（已移除 distance_mm 規定）
  assert.equal(validateTouchEvent(changed(DOWN, { height_px: -4.0 })), true);
  assert.equal(validateTouchEvent(changed(DOWN, { height_px: null })), true);
  // validateSimulatedEvent 拒收 vision 來源
  assert.equal(validateSimulatedEvent(changed(DOWN, { source: 'vision' })), false);
  assert.equal(validateTouchEvent(changed(DOWN, { source: 'vision' })), true);
});

test('與 tools/test_contract.py 一致的 7 種序列拒收案例', () => {
  const rejectedSequences = {
    'up with different press_id': [HOVER, DOWN, changed(UP, { press_id: 9 })],
    'up with different zone': [HOVER, DOWN, changed(UP, { zone: 'right' })],
    'up without down': [HOVER, changed(UP, { seq: 2 })],
    'double down': [HOVER, DOWN, changed(DOWN_RIGHT, { seq: 3 })],
    'press_id not increasing': [HOVER, DOWN, UP, changed(DOWN_RIGHT, { press_id: 1 })],
    'lost carrying stale press': [HOVER, DOWN, UP, changed(LOST, { seq: 4, press_id: 1 })],
    'seq not increasing': [HOVER, changed(DOWN, { seq: 1 })],
  };

  for (const [name, seq] of Object.entries(rejectedSequences)) {
    assert.throws(() => validateEventSequence(seq), `序列應拒收：${name}`);
  }
});

test('與 tools/test_contract.py 一致的 5 種按鈕設定拒收案例', () => {
  const edit = fn => {
    const copy = structuredClone(buttonConfig);
    fn(copy);
    return copy;
  };
  const rejectedConfigs = {
    'v1 version': edit(c => { c.schema_version = 1; }),
    'duplicate zone': edit(c => { c.buttons[1].zone = 'left'; }),
    'unknown action': edit(c => { c.buttons[0].action = 'servo_preset'; }),
    'missing long_press_ms': edit(c => { delete c.buttons[1].long_press_ms; }),
    'three buttons': edit(c => { c.buttons.push({ ...c.buttons[0] }); }),
  };

  for (const [name, config] of Object.entries(rejectedConfigs)) {
    assert.equal(validateButtonsConfig(config), false, `按鈕設定應拒收：${name}`);
    assert.throws(() => assertButtonsConfig(config), `assertButtonsConfig 應拒收：${name}`);
  }
});

test('light_toggle 每次按壓送一次切換，不依 x/y 判斷，重送與按住重複 down 拒收', () => {
  const receiver = createSimulation(buttons, 'desk-01', 'test-session');
  receiver.receive(makeEvent(1, 'hover'));
  // 即使 x/y 落在右側，只要 zone=left 就對應左鍵 light_toggle
  const down = makeEvent(2, 'touch_down', { zone: 'left', press_id: 1, x: 0.9, y: 0.9 });
  assert.equal(receiver.receive(down).action, 'light_toggle');
  assert.equal(receiver.receive(down).accepted, false);
  // 按住中 hover 合法但不重複觸發；重複 touch_down 被拒收
  assert.equal(receiver.receive(makeEvent(3, 'hover', { x: 0.64 })).action, null);
  assert.equal(receiver.receive(makeEvent(4, 'touch_down', { zone: 'right', press_id: 2 })).accepted, false);
  assert.equal(receiver.receive(makeEvent(5, 'touch_up', { zone: 'left', press_id: 1 })).accepted, true);
  assert.equal(receiver.receive(makeEvent(6, 'touch_down', { zone: 'left', press_id: 2 })).action, 'light_toggle');
});

test('music_control：短按於 touch_up 播／暫停；長按達設定門檻立刻切歌，放開不再切；lost 取消計時', () => {
  let clock = 0;
  const customButtons = buttons.map(b => (b.action === 'music_control' ? { ...b, long_press_ms: 2500 } : b));
  const receiver = createSimulation(customButtons, 'desk-01', 'test-session', { monotonicNow: () => clock });

  // 1. 短按 (< 2500ms)：touch_down 不動作，touch_up 切換播放／暫停
  receiver.receive(makeEvent(1, 'hover'));
  assert.equal(receiver.receive(makeEvent(2, 'touch_down', { zone: 'right', press_id: 1 })).action, null);
  clock = 2499;
  assert.equal(receiver.tick(), null);
  assert.equal(receiver.receive(makeEvent(3, 'touch_up', { zone: 'right', press_id: 1 })).action, 'music_play_pause');

  // 2. 長按 (>= 2500ms)：tick 立刻切下一首，放開不再觸發播放／暫停
  clock = 3000;
  assert.equal(receiver.receive(makeEvent(4, 'touch_down', { zone: 'right', press_id: 2 })).action, null);
  clock = 5499;
  assert.equal(receiver.tick(), null);
  clock = 5500;
  assert.equal(receiver.tick().action, 'music_next');
  assert.equal(receiver.tick(), null);
  assert.equal(receiver.receive(makeEvent(5, 'touch_up', { zone: 'right', press_id: 2 })).action, null);

  // 3. tracking_lost 取消長按計時且不動作，恢復後直接 down 無效，須先 hover
  clock = 6000;
  assert.equal(receiver.receive(makeEvent(6, 'touch_down', { zone: 'right', press_id: 3 })).action, null);
  clock = 7000;
  const lost = receiver.receive(makeEvent(7, 'tracking_lost', { press_id: 3 }));
  assert.equal(lost.accepted, true);
  assert.equal(lost.action, null);
  assert.equal(lost.pressedZone, null);
  clock = 10000;
  assert.equal(receiver.tick(), null);
  assert.equal(receiver.receive(makeEvent(8, 'touch_down', { zone: 'left', press_id: 4 })).action, null);
  receiver.receive(makeEvent(9, 'hover'));
  assert.equal(receiver.receive(makeEvent(10, 'touch_down', { zone: 'left', press_id: 4 })).action, 'light_toggle');
});

test('舊 session、錯 device、倒序、模式切換與新接收端檢查', () => {
  const receiver = createSimulation(buttons, 'desk-01', 'test-session');
  receiver.receive(makeEvent(2, 'hover'));
  for (const event of [
    makeEvent(1, 'touch_down'),
    makeEvent(3, 'touch_down', { session_id: 'old-session' }),
    makeEvent(3, 'touch_down', { device_id: 'other-desk' }),
  ]) {
    assert.equal(receiver.receive(event).accepted, false);
  }
  receiver.receive(makeEvent(4, 'touch_down', { zone: 'left', press_id: 1 }));
  const switched = receiver.receive(makeEvent(5, 'touch_down', { mode: 'surface_touch', zone: 'left', press_id: 2, height_px: 1.5 }));
  assert.equal(switched.action, null);
  assert.equal(switched.pressedZone, null);
  assert.equal(createSimulation(buttons, 'desk-01', 'test-session').receive(makeEvent(1, 'touch_down')).action, null);
});

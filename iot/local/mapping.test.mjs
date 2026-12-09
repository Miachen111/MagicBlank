import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMapping } from './mapping.mjs';

const { buttons } = JSON.parse(readFileSync(new URL('../../shared/buttons.json', import.meta.url), 'utf8'));
const fixtures = JSON.parse(readFileSync(new URL('../../shared/events.example.json', import.meta.url), 'utf8'));
const packet = { topic: 'ghosttouch/test/desk-01/touch' };
const event = (seq, name = 'hover', extra = {}) => ({ ...fixtures[0], timestamp_ms: 10000, seq, event: name, ...extra });
function ready() {
  const mapping = createMapping(buttons, { now: () => 10000 });
  mapping.connectionChanged({ fill: 'green' });
  mapping.reset();
  return mapping;
}

test('必須手動開始，再用 seq=1 hover 綁定 session', () => {
  const mapping = createMapping(buttons, { now: () => 10000 });
  mapping.connectionChanged({ fill: 'green' });
  assert.equal(mapping.receive(event(1), packet).diagnostic.accepted, false);
  mapping.reset();
  assert.equal(mapping.receive(event(1, 'touch_down'), packet).action, null);
  assert.equal(mapping.receive(event(1), packet).diagnostic.accepted, true);
  assert.equal(mapping.receive(event(2, 'touch_down'), packet).action.action, 'led_on');
});

test('兩區可映射，重送、按住跨區不產生第二次動作', () => {
  const mapping = ready();
  mapping.receive(event(1), packet);
  const down = event(2, 'touch_down');
  const action = mapping.receive(down, packet).action;
  assert.equal(action.action, 'led_on');
  assert.equal(action.executed, false);
  assert.equal(mapping.receive(down, packet).action, null);
  mapping.receive(event(3, 'hover', { x: 0.5 }), packet);
  assert.equal(mapping.receive(event(4, 'touch_down', { x: 0.5 }), packet).action, null);
  mapping.receive(event(5, 'touch_up'), packet);
  assert.equal(mapping.receive(event(6, 'touch_down', { x: 0.5 }), packet).action.action, 'led_off');
});

test('已綁定時拒收另一 session；斷線／重連必須手動重新開始', () => {
  const mapping = ready();
  mapping.receive(event(1), packet);
  assert.equal(mapping.receive(event(2, 'touch_down', { session_id: 'another' }), packet).action, null);
  mapping.connectionChanged({ fill: 'red' });
  assert.equal(mapping.receive(event(2, 'touch_down'), packet).action, null);
  mapping.connectionChanged({ fill: 'green' });
  assert.equal(mapping.receive(event(1), packet).diagnostic.accepted, false);
});

test('retained、錯版、未知深度與單機過期事件取消接收', () => {
  for (const [changes, metadata] of [
    [{}, { ...packet, retain: true }], [{ schema_version: 2 }, packet],
    [{ distance_mm: null }, packet], [{ timestamp_ms: 4000 }, packet],
    [{ timestamp_ms: 10001 }, packet],
  ]) {
    const mapping = ready();
    mapping.receive(event(1), packet);
    assert.equal(mapping.receive(event(2, 'touch_down', changes), metadata).action, null);
    assert.equal(mapping.receive(event(3, 'touch_down'), packet).action, null);
  }
});

test('區外與 Servo 不映射；lost 後直接按下無效', () => {
  for (const x of [0.3, 1, 0.8]) {
    const mapping = ready();
    mapping.receive(event(1), packet);
    assert.equal(mapping.receive(event(2, 'touch_down', { x }), packet).action, null);
  }
  const mapping = ready();
  mapping.receive(event(1), packet);
  mapping.receive(event(2, 'touch_down'), packet);
  mapping.receive(event(3, 'tracking_lost', { x: null, y: null, distance_mm: null }), packet);
  assert.equal(mapping.receive(event(4, 'touch_down'), packet).action, null);
  mapping.receive(event(5), packet);
  assert.equal(mapping.receive(event(6, 'touch_down'), packet).action.action, 'led_on');
});

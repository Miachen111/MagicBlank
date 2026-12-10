import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMapping } from './mapping.mjs';

const { buttons } = JSON.parse(readFileSync(new URL('../../shared/buttons.json', import.meta.url), 'utf8'));
const fixtures = JSON.parse(readFileSync(new URL('../../shared/events.example.json', import.meta.url), 'utf8'));
const packet = { topic: 'ghosttouch/test/desk-01/touch' };
const event = (seq, name = 'hover', extra = {}) => ({
  ...fixtures[0],
  timestamp_ms: 10000,
  seq,
  event: name,
  zone: name === 'touch_down' || name === 'touch_up' ? 'left' : null,
  press_id: name === 'touch_down' || name === 'touch_up' ? 1 : null,
  x: name === 'tracking_lost' ? null : 0.46,
  y: name === 'tracking_lost' ? null : 0.20,
  height_px: name === 'tracking_lost' ? null : (name === 'touch_down' ? 1.5 : 45.0),
  ...extra,
});
function ready(options = {}) {
  const mapping = createMapping(buttons, { now: () => 10000, ...options });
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
  assert.equal(mapping.receive(event(2, 'touch_down'), packet).action.action, 'light_toggle');
});

test('依 zone 映射 light_toggle 與 music_control，重送與重複 down 不產生第二次動作', () => {
  let clock = 0;
  const mapping = ready({ monotonicNow: () => clock });
  mapping.receive(event(1), packet);
  const down = event(2, 'touch_down', { zone: 'left', press_id: 1 });
  const action = mapping.receive(down, packet).action;
  assert.equal(action.action, 'light_toggle');
  assert.equal(action.zone, 'left');
  assert.equal(action.executed, false);
  assert.equal(mapping.receive(down, packet).action, null);
  mapping.receive(event(3, 'hover', { x: 0.64 }), packet);
  assert.equal(mapping.receive(event(4, 'touch_down', { zone: 'right', press_id: 2 }), packet).action, null);
  mapping.receive(event(5, 'touch_up', { zone: 'left', press_id: 1 }), packet);

  // 右鍵短按：touch_down 不動作，touch_up 切換播放／暫停
  assert.equal(mapping.receive(event(6, 'touch_down', { zone: 'right', press_id: 2 }), packet).action, null);
  clock = 1000;
  assert.equal(mapping.receive(event(7, 'touch_up', { zone: 'right', press_id: 2 }), packet).action.action, 'music_play_pause');

  // 右鍵長按達 3000ms：tick 立刻切下一首，放開不再切換
  clock = 2000;
  mapping.receive(event(8, 'touch_down', { zone: 'right', press_id: 3 }), packet);
  clock = 5000;
  assert.equal(mapping.tick().action.action, 'music_next');
  assert.equal(mapping.receive(event(9, 'touch_up', { zone: 'right', press_id: 3 }), packet).action, null);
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

test('retained、v1 錯版、無效欄位與單機過期事件取消接收', () => {
  for (const [changes, metadata] of [
    [{}, { ...packet, retain: true }],
    [{ schema_version: 1 }, packet],
    [{ zone: null }, packet],
    [{ timestamp_ms: 4000 }, packet],
    [{ timestamp_ms: 10001 }, packet],
  ]) {
    const mapping = ready();
    mapping.receive(event(1), packet);
    assert.equal(mapping.receive(event(2, 'touch_down', changes), metadata).action, null);
    assert.equal(mapping.receive(event(3, 'touch_down', { press_id: 2 }), packet).action, null);
  }
});

test('停用按鈕不映射；lost 取消按壓與音樂長按，恢復後直接按下無效', () => {
  const disabled = buttons.map(b => (b.zone === 'left' ? { ...b, enabled: false } : b));
  const mDisabled = createMapping(disabled, { now: () => 10000 });
  mDisabled.connectionChanged({ fill: 'green' });
  mDisabled.reset();
  mDisabled.receive(event(1), packet);
  assert.equal(mDisabled.receive(event(2, 'touch_down', { zone: 'left', press_id: 1 }), packet).action, null);

  let clock = 0;
  const mapping = ready({ monotonicNow: () => clock });
  mapping.receive(event(1), packet);
  mapping.receive(event(2, 'touch_down', { zone: 'right', press_id: 1 }), packet);
  clock = 1500;
  mapping.receive(event(3, 'tracking_lost', { press_id: 1 }), packet);
  clock = 5000;
  assert.equal(mapping.tick(), null);
  assert.equal(mapping.receive(event(4, 'touch_down', { zone: 'left', press_id: 2 }), packet).action, null);
  mapping.receive(event(5), packet);
  assert.equal(mapping.receive(event(6, 'touch_down', { zone: 'left', press_id: 2 }), packet).action.action, 'light_toggle');
});

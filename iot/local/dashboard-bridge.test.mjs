import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDashboardBridge } from './dashboard-bridge.mjs';
import { createMockLed } from './mock-led.mjs';

const buttons = JSON.parse(readFileSync(new URL('../../shared/buttons.json', import.meta.url), 'utf8')).buttons;
const touch = (event, seq, extra = {}) => ({
  schema_version: 2,
  device_id: 'desk-01',
  session_id: 'ws-session-1',
  seq,
  timestamp_ms: 10000,
  source: 'simulated',
  mode: 'pinch',
  event,
  zone: event === 'touch_down' || event === 'touch_up' ? 'left' : null,
  press_id: event === 'touch_down' || event === 'touch_up' ? 1 : null,
  x: event === 'tracking_lost' ? null : 0.46,
  y: event === 'tracking_lost' ? null : 0.20,
  height_px: null,
  confidence: null,
  ...extra,
});

function fixture() {
  let clock = 0;
  let ids = 0;
  const bridge = createDashboardBridge(buttons, {
    now: () => 10000,
    monotonicNow: () => clock,
    timestampNow: () => 10000,
    newId: () => String(++ids),
  });
  bridge.connectionChanged({ fill: 'green' });
  const device = createMockLed({ deviceId: 'desk-01', sessionId: 'ws-session-1', now: () => 10000, followSimulatedSessions: true });
  return { bridge, device, setClock: value => { clock = value; } };
}

test('瀏覽器 reset 與合法 v2 觸控經 MQTT 管線完成模擬切換與回報廣播', () => {
  const { bridge, device, setClock } = fixture();
  const reset = bridge.receiveClient({ type: 'reset' });
  assert.equal(reset.wsMessages[0].type, 'status');
  assert.equal(reset.wsMessages[0].mqttOnline, true);

  const forwardedHover = bridge.receiveClient({ type: 'touch', event: touch('hover', 1) });
  assert.equal(forwardedHover.mqttTouch.seq, 1);
  const onHover = bridge.receiveTouch(forwardedHover.mqttTouch);
  assert.equal(onHover.mqttCommand, null);
  assert.equal(onHover.wsMessages[0].type, 'touch');
  assert.equal(onHover.wsMessages[0].diagnostic.accepted, true);

  const forwardedDown = bridge.receiveClient({ type: 'touch', event: touch('touch_down', 2, { zone: 'left', press_id: 1 }) });
  const onDown = bridge.receiveTouch(forwardedDown.mqttTouch);
  assert.equal(onDown.mqttCommand.value, true);
  assert.equal(onDown.wsMessages.length, 2);
  assert.equal(onDown.wsMessages[1].type, 'command');
  assert.equal(onDown.wsMessages[1].verdict, 'WAIT');

  const reply = device.receive(onDown.mqttCommand).state;
  const onState = bridge.receiveState(reply);
  assert.equal(onState.wsMessages[0].type, 'state');
  assert.equal(onState.wsMessages[0].verdict, 'PASS');
  assert.equal(onState.wsMessages[0].snapshot.led, true);

  // 放開左鍵，再按右鍵長按達 3000ms -> sweep 立刻廣播 music_next
  bridge.receiveTouch(touch('touch_up', 3, { zone: 'left', press_id: 1 }));
  bridge.receiveTouch(touch('touch_down', 4, { zone: 'right', press_id: 2 }));
  setClock(3000);
  const longPress = bridge.sweep();
  assert.equal(longPress.wsMessages[0].type, 'music');
  assert.equal(longPress.wsMessages[0].action, 'music_next');
});

test('拒絕非模擬、v1 或無效瀏覽器觸控，以及非白名單按鈕設定', () => {
  const { bridge } = fixture();
  bridge.receiveClient({ type: 'reset' });
  const vision = bridge.receiveClient({ type: 'touch', event: touch('hover', 1, { source: 'vision' }) });
  assert.equal(vision.mqttTouch, null);
  assert.equal(vision.wsMessages[0].verdict, 'FAIL');
  const v1Event = bridge.receiveClient({ type: 'touch', event: touch('hover', 1, { schema_version: 1 }) });
  assert.equal(v1Event.mqttTouch, null);
  assert.equal(v1Event.wsMessages[0].verdict, 'FAIL');
  const otherDesk = bridge.receiveClient({ type: 'touch', event: touch('hover', 1, { device_id: 'desk-02' }) });
  assert.equal(otherDesk.mqttTouch, null);
  assert.equal(otherDesk.wsMessages[0].verdict, 'FAIL');
  const badButtons = bridge.receiveClient({
    type: 'buttons',
    buttons: [
      { zone: 'left', label: '非法', action: 'servo_preset', enabled: true },
      { zone: 'right', label: '音樂', action: 'music_control', enabled: true, long_press_ms: 3000 },
    ],
  });
  assert.equal(badButtons.wsMessages[0].verdict, 'FAIL');
});

test('執行端無回應時 sweep 廣播 timeout 且不偽造 state 回報', () => {
  const { bridge, setClock } = fixture();
  bridge.receiveClient({ type: 'reset' });
  bridge.receiveTouch(touch('hover', 1));
  const sent = bridge.receiveTouch(touch('touch_down', 2, { zone: 'left', press_id: 1 }));
  assert.ok(sent.mqttCommand);
  setClock(1999);
  assert.equal(bridge.sweep(), null);
  setClock(2000);
  const expired = bridge.sweep();
  assert.equal(expired.wsMessages[0].type, 'timeout');
  assert.equal(expired.wsMessages[0].verdict, 'FAIL');
  assert.equal(expired.wsMessages[0].snapshot.led, null);
});

test('MQTT 斷線時拒絕轉發並廣播離線狀態', () => {
  const { bridge } = fixture();
  const offline = bridge.connectionChanged({ fill: 'red' });
  assert.equal(offline.wsMessages[0].mqttOnline, false);
  assert.equal(offline.wsMessages[0].led, null);
  const blocked = bridge.receiveClient({ type: 'touch', event: touch('hover', 1) });
  assert.equal(blocked.mqttTouch, null);
  assert.equal(blocked.wsMessages[0].verdict, 'FAIL');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createV1Receiver } from './v1-session.mjs';
import { createGpiodLedDriver, createHardwareLedDriver, createV1Executor } from './v1-executor.mjs';
import { createHardwareServoDriver, createV1LightExecutor, validateServoSafetyConfig } from './v1-light-executor.mjs';
import { readMqttConfig } from './mqtt-config.mjs';

const buttons = JSON.parse(readFileSync(new URL('../../shared/buttons.json', import.meta.url), 'utf8')).buttons;

const makeHello = (extra = {}) => ({
  schema_version: 1,
  device_id: 'desk-01',
  session_id: 'vision-sess-1',
  source: 'vision',
  mode: 'surface_touch',
  timestamp_ms: 1000,
  ...extra,
});

const makeTouch = (event, seq, extra = {}) => ({
  schema_version: 1,
  device_id: 'desk-01',
  session_id: 'vision-sess-1',
  seq,
  timestamp_ms: 1000 + seq,
  source: 'vision',
  mode: 'surface_touch',
  event,
  x: event === 'tracking_lost' ? null : 0.2,
  y: event === 'tracking_lost' ? null : 0.5,
  distance_mm: event === 'tracking_lost' ? null : (event === 'touch_down' ? 2.0 : 25.0),
  confidence: event === 'tracking_lost' ? null : 0.9,
  ...extra,
});

function fixture(options = {}) {
  let clock = 0;
  let idSeq = 0;
  const receiver = createV1Receiver(buttons, {
    monotonicNow: () => clock,
    timestampNow: () => 50000,
    newId: () => String(++idSeq),
    ...options,
  });
  receiver.connectionChanged(true);
  const executor = createV1Executor({ allowSimulated: options.allowSimulated ?? false, now: () => 50001 });
  return { receiver, executor, setClock: value => { clock = value; } };
}

test('預設硬體安全模式拒絕 simulated 握手與觸控，但接受 vision 三步握手並完成 LED 開關', () => {
  const { receiver, executor } = fixture();
  assert.equal(receiver.receiveHello(makeHello({ source: 'simulated' })).code, 'SIMULATED_NOT_ALLOWED');
  assert.equal(receiver.receiveTouch(makeTouch('hover', 1)).code, 'NO_ACTIVE_SESSION');

  const readyRes = receiver.receiveHello(makeHello());
  assert.equal(readyRes.verdict, 'WAIT');
  assert.ok(readyRes.ready.handshake_nonce);

  const ackRes = receiver.receiveAck({
    schema_version: 1,
    device_id: 'desk-01',
    session_id: 'vision-sess-1',
    source: 'vision',
    handshake_nonce: readyRes.ready.handshake_nonce,
    timestamp_ms: 1001,
  });
  assert.equal(ackRes.code, 'SESSION_ACTIVE');

  // First touch_down before hover must be rejected
  assert.equal(receiver.receiveTouch(makeTouch('touch_down', 1)).code, 'NOT_ARMED');

  // Hover then touch_down on LED ON
  assert.equal(receiver.receiveTouch(makeTouch('hover', 2)).verdict, 'INFO');
  const onCmd = receiver.receiveTouch(makeTouch('touch_down', 3));
  assert.equal(onCmd.verdict, 'WAIT');
  assert.equal(onCmd.command.source, 'vision');
  assert.equal(onCmd.command.value, true);

  const onState = executor.receive(onCmd.command).state;
  assert.equal(receiver.receiveState(onState).verdict, 'PASS');
  assert.equal(receiver.snapshot().led, true);

  // Release, hover LED OFF, press LED OFF
  receiver.receiveTouch(makeTouch('touch_up', 4));
  receiver.receiveTouch(makeTouch('hover', 5, { x: 0.5 }));
  const offCmd = receiver.receiveTouch(makeTouch('touch_down', 6, { x: 0.5 }));
  const offState = executor.receive(offCmd.command).state;
  assert.equal(receiver.receiveState(offState).verdict, 'PASS');
  assert.equal(receiver.snapshot().led, false);
});

test('錯誤 nonce 或過期握手不中斷現行 session；新握手退役舊 session 防重播', () => {
  const { receiver, setClock } = fixture();
  const r1 = receiver.receiveHello(makeHello({ session_id: 's1' })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's1', source: 'vision', handshake_nonce: r1.handshake_nonce, timestamp_ms: 1 });
  receiver.receiveTouch(makeTouch('hover', 1, { session_id: 's1' }));

  // Replayed / un-acked hello with wrong nonce must not kill active s1
  const r2 = receiver.receiveHello(makeHello({ session_id: 's2' })).ready;
  assert.equal(receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's2', source: 'vision', handshake_nonce: 'wrong', timestamp_ms: 2 }).code, 'INVALID_HANDSHAKE_NONCE');
  assert.equal(receiver.snapshot().activeSessionId, 's1');

  // Expire r2 past 5000ms monotonic clock
  setClock(5000);
  assert.equal(receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's2', source: 'vision', handshake_nonce: r2.handshake_nonce, timestamp_ms: 3 }).code, 'HANDSHAKE_EXPIRED');
  assert.equal(receiver.snapshot().activeSessionId, 's1');

  // Complete valid handshake for s3 -> retires s1 permanently
  const r3 = receiver.receiveHello(makeHello({ session_id: 's3' })).ready;
  assert.equal(receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's3', source: 'vision', handshake_nonce: r3.handshake_nonce, timestamp_ms: 4 }).code, 'SESSION_ACTIVE');
  assert.equal(receiver.receiveTouch(makeTouch('touch_down', 2, { session_id: 's1' })).code, 'SESSION_NOT_ACTIVE');
  assert.equal(receiver.receiveHello(makeHello({ session_id: 's1' })).code, 'SESSION_RETIRED');
});

test('MQTT 斷線撤銷 session、跨機時間戳不同步仍不影響握手、硬體驅動未設腳位明確報錯', () => {
  const { receiver, executor, setClock } = fixture();
  // Sender timestamp_ms=0 (totally unsynchronized clock vs receiver 50000) still works via receiver monotonic clock
  const ready = receiver.receiveHello(makeHello({ timestamp_ms: 0 })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 'vision-sess-1', source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 0 });
  receiver.receiveTouch(makeTouch('hover', 1, { timestamp_ms: 0 }));

  // Disconnect revokes active session
  assert.equal(receiver.connectionChanged(false).verdict, 'FAIL');
  receiver.connectionChanged(true);
  assert.equal(receiver.receiveTouch(makeTouch('touch_down', 2)).code, 'NO_ACTIVE_SESSION');

  // Timeout check on new session
  const r2 = receiver.receiveHello(makeHello({ session_id: 's-timeout' })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's-timeout', source: 'vision', handshake_nonce: r2.handshake_nonce, timestamp_ms: 0 });
  receiver.receiveTouch(makeTouch('hover', 1, { session_id: 's-timeout' }));
  assert.ok(receiver.receiveTouch(makeTouch('touch_down', 2, { session_id: 's-timeout' })).command);
  setClock(2000);
  assert.equal(receiver.sweep().code, 'COMMAND_TIMEOUT');

  // Executor rejects simulated command when allowSimulated=false
  const simRejected = executor.receive({
    schema_version: 1, command_id: 'cmd-sim', device_id: 'desk-01', session_id: 's-sim',
    trigger_seq: 2, source: 'simulated', device: 'led', action: 'set', value: true, timestamp_ms: 0,
  });
  assert.equal(simRejected.state.result, 'rejected');
  assert.equal(simRejected.state.error, 'SIMULATED_NOT_ALLOWED');

  // Hardware driver placeholder refuses to guess GPIO chip or pin
  assert.throws(() => createHardwareLedDriver(), /不可猜測/);
});

test('跨機 MQTT 設定強制帳密，本機 loopback 允許匿名', () => {
  const local = readMqttConfig({});
  assert.equal(local.loopback, true);
  assert.deepEqual(local.connectOptions, {});

  assert.throws(() => readMqttConfig({ MQTT_HOST: '192.0.2.10' }), /禁止跨機匿名連線/);
  assert.throws(() => readMqttConfig({ MQTT_HOST: '192.0.2.10', MQTT_USERNAME: 'desk01' }), /禁止跨機匿名連線/);

  const remote = readMqttConfig({ MQTT_HOST: '192.0.2.10', MQTT_USERNAME: 'desk01', MQTT_PASSWORD: 'demo-only-password' });
  assert.equal(remote.loopback, false);
  assert.equal(remote.url, 'mqtt://192.0.2.10:1883');
  assert.equal(remote.connectOptions.username, 'desk01');
});

test('Pi 5 gpiod 驅動正確產生 v2／v1 gpioset 指令並誠實回報 gpio_commanded', () => {
  const calls = [];
  const driverV2 = createGpiodLedDriver({
    chip: 'gpiochip4', pin: 17, activeHigh: true, apiVersion: 'v2',
    execRunner: (cmd, args) => calls.push([cmd, args]),
  });
  const execV2 = createV1Executor({ driver: driverV2, now: () => 20000 });
  const cmdOn = {
    schema_version: 1, command_id: 'cmd-gpio-1', device_id: 'desk-01', session_id: 's-gpio',
    trigger_seq: 2, source: 'vision', device: 'led', action: 'set', value: true, timestamp_ms: 19999,
  };
  const resOn = execV2.receive(cmdOn);
  assert.equal(resOn.state.result, 'applied');
  assert.equal(resOn.state.observation, 'gpio_commanded');
  assert.equal(resOn.state.reported_state.led, true);
  assert.deepEqual(calls[0], ['gpioset', ['-c', 'gpiochip4', '-t0', '17=1']]);

  const callsV1 = [];
  const driverV1 = createGpiodLedDriver({
    chip: 'gpiochip0', pin: 17, activeHigh: false, apiVersion: 'v1',
    execRunner: (cmd, args) => callsV1.push([cmd, args]),
  });
  driverV1.setLed(true);
  assert.deepEqual(callsV1[0], ['gpioset', ['gpiochip0', '17=0']]);
});

test('Pi 4 light-01 雙機路由與 MG996R 安全參數閘門', () => {
  // Safety gate rejects unverified power or missing angles
  assert.throws(() => validateServoSafetyConfig({ pin: 13, minAngle: 0, maxAngle: 180, neutralAngle: 90, pressAngle: 120, holdMs: 300, powerVerified: false }), /供電安全/);
  assert.throws(() => createHardwareServoDriver({ pin: 13, minAngle: 0, maxAngle: 180, neutralAngle: 90, pressAngle: 120, holdMs: 300, powerVerified: true }), /尚未綁定實機 PWM/);

  // Enable servo_preset only inside this isolated test copy to verify dual-device routing
  const enabledButtons = buttons.map(b => (b.id === 'servo_preset' ? { ...b, enabled: true } : b));
  let clock = 0;
  let seqId = 0;
  const receiver = createV1Receiver(enabledButtons, {
    monotonicNow: () => clock, timestampNow: () => 60000, newId: () => String(++seqId),
  });
  receiver.connectionChanged(true);
  const lightExec = createV1LightExecutor({ deviceId: 'light-01', now: () => 60001 });

  const ready = receiver.receiveHello(makeHello({ session_id: 's-light' })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's-light', source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 1 });
  receiver.receiveTouch(makeTouch('hover', 1, { session_id: 's-light', x: 0.8 }));
  const routed = receiver.receiveTouch(makeTouch('touch_down', 2, { session_id: 's-light', x: 0.8 }));
  assert.equal(routed.command, null);
  assert.equal(routed.lightCommand.device_id, 'light-01');
  assert.equal(routed.lightCommand.device, 'servo');

  const lightReply = lightExec.receive(routed.lightCommand).state;
  assert.equal(lightReply.result, 'applied');
  assert.equal(lightReply.reported_state.preset, 'default');
  assert.equal(receiver.receiveState(lightReply).verdict, 'PASS');
  assert.equal(receiver.snapshot().lightPreset, 'default');
});

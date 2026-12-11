import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { assertV2TouchEvent, createV1Receiver } from './v1-session.mjs';
import { createGpiodLedDriver, createHardwareLedDriver, createV1Executor } from './v1-executor.mjs';
import { createHardwareServoDriver, createV1LightExecutor, validateServoSafetyConfig } from './v1-light-executor.mjs';
import {
  buildMpvArgs,
  createMpvMusicDriver,
  createV1MusicExecutor,
  listAudioTracks,
  validateMusicVolume,
} from './v1-music-executor.mjs';
import { readMqttConfig } from './mqtt-config.mjs';

const require = createRequire(import.meta.url);
const buttonConfig = JSON.parse(readFileSync(new URL('../../shared/buttons.json', import.meta.url), 'utf8'));
const { buttons } = buttonConfig;
const fixtures = JSON.parse(readFileSync(new URL('../../shared/events.example.json', import.meta.url), 'utf8'));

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
  schema_version: 2,
  device_id: 'desk-01',
  session_id: 'vision-sess-1',
  seq,
  timestamp_ms: 1000 + seq,
  source: 'vision',
  mode: 'surface_touch',
  event,
  zone: event === 'touch_down' || event === 'touch_up' ? 'left' : null,
  press_id: event === 'touch_down' || event === 'touch_up' ? 1 : null,
  x: event === 'tracking_lost' ? null : 0.46,
  y: event === 'tracking_lost' ? null : 0.20,
  height_px: event === 'tracking_lost' ? null : (event === 'touch_down' ? 1.5 : 45.0),
  confidence: null,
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
  const lightExec = createV1LightExecutor({ deviceId: 'light-01', allowSimulated: options.allowSimulated ?? false, now: () => 50001 });
  const ledExec = createV1Executor({ allowSimulated: options.allowSimulated ?? false, now: () => 50001 });
  return { receiver, lightExec, ledExec, setClock: value => { clock = value; } };
}

test('Node-RED settings.cjs 可正常載入 v2 buttons.json 並建立各模組', async () => {
  const settings = require('./settings.cjs');
  const api = await settings.functionGlobalContext.magicblankMapping;
  assert.equal(api.buttons.length, 2);
  assert.equal(typeof api.create, 'function');
  assert.equal(typeof api.createTracker, 'function');
  assert.equal(typeof api.createDashboardBridge, 'function');
  assert.equal(typeof api.createV1Receiver, 'function');
  assert.ok(api.createV1Receiver());
});

test('v2 觸控事件驗證器與 tools/test_contract.py 拒收案例完全一致', () => {
  const [HOVER, DOWN, , , LOST] = fixtures;
  const changed = (base, fields) => ({ ...structuredClone(base), source: 'vision', ...fields });
  const v1Style = changed(DOWN, { distance_mm: 2.0 });
  delete v1Style.height_px;

  for (const [name, bad] of Object.entries({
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
  })) {
    assert.throws(() => assertV2TouchEvent(bad), `assertV2TouchEvent 應拒收：${name}`);
  }
  assert.doesNotThrow(() => assertV2TouchEvent(changed(DOWN, { height_px: -4.0 })));
  assert.doesNotThrow(() => assertV2TouchEvent(changed(DOWN, { height_px: null })));
});

test('預設硬體安全模式拒絕 simulated，接受 vision s1 握手與 v2 light_toggle 每次送按壓命令給 light-01', () => {
  const { receiver, lightExec } = fixture();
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

  // 第一次未經 hover 直接 touch_down 須拒收
  assert.equal(receiver.receiveTouch(makeTouch('touch_down', 1, { zone: 'left', press_id: 1 })).code, 'NOT_ARMED');

  // hover 後按左鍵 (light_toggle) -> 送 press_switch 給 light-01
  assert.equal(receiver.receiveTouch(makeTouch('hover', 2)).verdict, 'INFO');
  const first = receiver.receiveTouch(makeTouch('touch_down', 3, { zone: 'left', press_id: 1, height_px: -2.5 }));
  assert.equal(first.verdict, 'WAIT');
  // 按下指示燈：desk-01 LED 亮（與 light-01 命令分開）
  assert.equal(first.command.device_id, 'desk-01');
  assert.equal(first.command.device, 'led');
  assert.equal(first.command.value, true);
  assert.equal(first.lightCommand.device_id, 'light-01');
  assert.equal(first.lightCommand.device, 'servo');
  assert.equal(first.lightCommand.action, 'press_switch');
  assert.equal(first.lightCommand.value, 'press');
  assert.equal(first.lightCommand.source, 'vision');

  const firstState = lightExec.receive(first.lightCommand).state;
  assert.equal(firstState.result, 'applied');
  assert.equal(firstState.reported_state.action, 'press_switch');
  assert.equal(receiver.receiveState(firstState).verdict, 'PASS');

  // 放開後再按一次左鍵：不保存燈狀態，同樣送一次 press_switch 命令（新 command_id）
  assert.equal(receiver.receiveTouch(makeTouch('touch_up', 4, { zone: 'left', press_id: 1 })).verdict, 'INFO');
  const second = receiver.receiveTouch(makeTouch('touch_down', 5, { zone: 'left', press_id: 2 }));
  assert.equal(second.verdict, 'WAIT');
  assert.equal(second.lightCommand.action, 'press_switch');
  assert.notEqual(second.lightCommand.command_id, first.lightCommand.command_id);
  const secondState = lightExec.receive(second.lightCommand).state;
  assert.equal(receiver.receiveState(secondState).verdict, 'PASS');
  assert.equal(lightExec.snapshot().executions, 2);
});

function activeFixture(options = {}) {
  const f = fixture(options);
  const ready = f.receiver.receiveHello(makeHello()).ready;
  f.receiver.receiveAck({
    schema_version: 1, device_id: 'desk-01', session_id: 'vision-sess-1',
    source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 1,
  });
  return f;
}

test('按下指示燈：touch_down 亮、touch_up 熄、只在狀態改變時送命令，desk-01 回報判 PASS', () => {
  const { receiver, ledExec } = activeFixture();
  // 啟動後狀態未知，第一筆 hover 先送熄
  const hover = receiver.receiveTouch(makeTouch('hover', 1));
  assert.equal(hover.command.value, false);
  assert.equal(hover.command.trigger_seq, 1);
  const offState = ledExec.receive(hover.command).state;
  assert.equal(receiver.receiveState(offState).verdict, 'PASS');
  assert.equal(receiver.receiveTouch(makeTouch('hover', 2)).command, null);

  // 右鍵（音樂）按住：亮；按住中 hover 不重送；放開：熄，同時仍有播／暫停
  const down = receiver.receiveTouch(makeTouch('touch_down', 3, { zone: 'right', press_id: 1 }));
  assert.equal(down.command.value, true);
  assert.equal(down.command.action, 'set');
  assert.equal(down.command.device, 'led');
  const onState = ledExec.receive(down.command).state;
  const onRes = receiver.receiveState(onState);
  assert.equal(onRes.verdict, 'PASS');
  assert.match(onRes.message, /指示燈已亮/);
  assert.equal(receiver.snapshot().led, true);
  assert.equal(receiver.receiveTouch(makeTouch('hover', 4)).command, null);
  const up = receiver.receiveTouch(makeTouch('touch_up', 5, { zone: 'right', press_id: 1 }));
  assert.equal(up.musicAction.type, 'play_pause');
  assert.equal(up.command.value, false);
  assert.equal(receiver.receiveState(ledExec.receive(up.command).state).verdict, 'PASS');
  assert.equal(receiver.snapshot().led, false);
  assert.equal(receiver.snapshot().indicatorOn, false);
});

test('按下指示燈：tracking_lost 熄、重新連線後先送熄、回報失敗後下一筆重送、可關閉', () => {
  const { receiver, ledExec } = activeFixture();
  receiver.receiveTouch(makeTouch('hover', 1));
  const down = receiver.receiveTouch(makeTouch('touch_down', 2, { zone: 'left', press_id: 1 }));
  assert.equal(down.command.value, true);
  const lost = receiver.receiveTouch(makeTouch('tracking_lost', 3, { press_id: 1 }));
  assert.equal(lost.command.value, false);

  // desk-01 回報 failed：狀態視為未知，下一筆事件再送一次熄
  const failed = { ...ledExec.receive(lost.command).state };
  failed.result = 'failed';
  failed.error = 'DRIVER_ERROR';
  assert.equal(receiver.receiveState(failed).verdict, 'FAIL');
  assert.equal(receiver.snapshot().indicatorOn, null);
  const retry = receiver.receiveTouch(makeTouch('hover', 4));
  assert.equal(retry.command.value, false);
  assert.equal(retry.command.trigger_seq, 4);

  // MQTT 斷線後重連並重新握手：第一筆事件先送熄
  receiver.connectionChanged(false);
  assert.equal(receiver.snapshot().indicatorOn, null);
  receiver.connectionChanged(true);
  const ready = receiver.receiveHello(makeHello({ session_id: 'vision-sess-2' })).ready;
  receiver.receiveAck({
    schema_version: 1, device_id: 'desk-01', session_id: 'vision-sess-2',
    source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 2,
  });
  const first = receiver.receiveTouch(makeTouch('hover', 1, { session_id: 'vision-sess-2' }));
  assert.equal(first.command.value, false);
  assert.equal(first.command.session_id, 'vision-sess-2');

  // pressIndicator:false 時不送任何 desk-01 命令
  const off = activeFixture({ pressIndicator: false }).receiver;
  assert.equal(off.receiveTouch(makeTouch('hover', 1)).command, null);
  assert.equal(off.receiveTouch(makeTouch('touch_down', 2, { zone: 'right', press_id: 1 })).command, null);
});

test('v2 music_control 短按播／暫停、長按滿 long_press_ms 立刻切歌、放開不再切、lost 取消長按與序列違規拒收', () => {
  const { receiver, setClock } = fixture();
  const ready = receiver.receiveHello(makeHello()).ready;
  receiver.receiveAck({
    schema_version: 1, device_id: 'desk-01', session_id: 'vision-sess-1',
    source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 1,
  });
  receiver.receiveTouch(makeTouch('hover', 1));

  // 1. 短按：touch_down 不切歌，未滿 3000ms 放開切播／暫停
  const down1 = receiver.receiveTouch(makeTouch('touch_down', 2, { zone: 'right', press_id: 1 }));
  assert.equal(down1.musicAction, null);
  setClock(2999);
  assert.equal(receiver.sweep(), null);
  const up1 = receiver.receiveTouch(makeTouch('touch_up', 3, { zone: 'right', press_id: 1 }));
  assert.equal(up1.verdict, 'PASS');
  assert.equal(up1.musicAction.type, 'play_pause');

  // 2. 長按：達 3000ms 於 sweep 立刻切下一首；放開時不再觸發 play_pause
  setClock(5000);
  receiver.receiveTouch(makeTouch('touch_down', 4, { zone: 'right', press_id: 2 }));
  setClock(8000);
  const next = receiver.sweep();
  assert.equal(next.verdict, 'PASS');
  assert.equal(next.musicAction.type, 'next_track');
  assert.equal(receiver.sweep(), null);
  const up2 = receiver.receiveTouch(makeTouch('touch_up', 5, { zone: 'right', press_id: 2 }));
  assert.equal(up2.musicAction, null);

  // 3. tracking_lost 取消長按計時且不動作；且不匹配的 press_id／zone 被拒收
  setClock(9000);
  receiver.receiveTouch(makeTouch('touch_down', 6, { zone: 'right', press_id: 3 }));
  assert.equal(receiver.receiveTouch(makeTouch('touch_up', 7, { zone: 'left', press_id: 3 })).code, 'PRESS_MISMATCH');
  assert.equal(receiver.receiveTouch(makeTouch('touch_up', 7, { zone: 'right', press_id: 9 })).code, 'PRESS_MISMATCH');
  assert.equal(receiver.receiveTouch(makeTouch('tracking_lost', 7, { press_id: 9 })).code, 'PRESS_MISMATCH');
  const lost = receiver.receiveTouch(makeTouch('tracking_lost', 7, { press_id: 3 }));
  assert.equal(lost.verdict, 'INFO');
  assert.equal(lost.musicAction, null);
  setClock(15000);
  assert.equal(receiver.sweep(), null);
});

test('錯誤 nonce 或過期握手不中斷現行 session；新握手退役舊 session 防重播', () => {
  const { receiver, setClock } = fixture();
  const r1 = receiver.receiveHello(makeHello({ session_id: 's1' })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's1', source: 'vision', handshake_nonce: r1.handshake_nonce, timestamp_ms: 1 });
  receiver.receiveTouch(makeTouch('hover', 1, { session_id: 's1' }));

  const r2 = receiver.receiveHello(makeHello({ session_id: 's2' })).ready;
  assert.equal(receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's2', source: 'vision', handshake_nonce: 'wrong', timestamp_ms: 2 }).code, 'INVALID_HANDSHAKE_NONCE');
  assert.equal(receiver.snapshot().activeSessionId, 's1');

  setClock(5000);
  assert.equal(receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's2', source: 'vision', handshake_nonce: r2.handshake_nonce, timestamp_ms: 3 }).code, 'HANDSHAKE_EXPIRED');
  assert.equal(receiver.snapshot().activeSessionId, 's1');

  const r3 = receiver.receiveHello(makeHello({ session_id: 's3' })).ready;
  assert.equal(receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's3', source: 'vision', handshake_nonce: r3.handshake_nonce, timestamp_ms: 4 }).code, 'SESSION_ACTIVE');
  assert.equal(receiver.receiveTouch(makeTouch('touch_down', 2, { session_id: 's1', zone: 'left', press_id: 1 })).code, 'SESSION_NOT_ACTIVE');
  assert.equal(receiver.receiveHello(makeHello({ session_id: 's1' })).code, 'SESSION_RETIRED');
});

test('MQTT 斷線撤銷 session、跨機時間戳不同步仍不影響握手、命令逾時與硬體驅動未設腳位報錯', () => {
  const { receiver, ledExec, setClock } = fixture();
  const ready = receiver.receiveHello(makeHello({ timestamp_ms: 0 })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 'vision-sess-1', source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 0 });
  receiver.receiveTouch(makeTouch('hover', 1, { timestamp_ms: 0 }));

  assert.equal(receiver.connectionChanged(false).verdict, 'FAIL');
  receiver.connectionChanged(true);
  assert.equal(receiver.receiveTouch(makeTouch('touch_down', 2, { zone: 'left', press_id: 1 })).code, 'NO_ACTIVE_SESSION');

  const r2 = receiver.receiveHello(makeHello({ session_id: 's-timeout' })).ready;
  receiver.receiveAck({ schema_version: 1, device_id: 'desk-01', session_id: 's-timeout', source: 'vision', handshake_nonce: r2.handshake_nonce, timestamp_ms: 0 });
  receiver.receiveTouch(makeTouch('hover', 1, { session_id: 's-timeout' }));
  assert.ok(receiver.receiveTouch(makeTouch('touch_down', 2, { session_id: 's-timeout', zone: 'left', press_id: 1 })).lightCommand);
  setClock(2000);
  assert.equal(receiver.sweep().code, 'COMMAND_TIMEOUT');

  const simRejected = ledExec.receive({
    schema_version: 1, command_id: 'cmd-sim', device_id: 'desk-01', session_id: 's-sim',
    trigger_seq: 2, source: 'simulated', device: 'led', action: 'set', value: true, timestamp_ms: 0,
  });
  assert.equal(simRejected.state.result, 'rejected');
  assert.equal(simRejected.state.error, 'SIMULATED_NOT_ALLOWED');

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

test('Pi 4 light-01 MG996R 安全參數閘門與拒收 simulated 命令', () => {
  const servo = { pin: 13, restUs: 1200, pressUs: 1900, holdMs: 400, settleMs: 1000, powerVerified: true };
  assert.throws(() => validateServoSafetyConfig({ ...servo, powerVerified: false }), /供電安全/);
  assert.throws(() => validateServoSafetyConfig({ ...servo, restUs: undefined }), /不可猜測/);
  assert.throws(() => validateServoSafetyConfig({ ...servo, pressUs: 2100 }), /不可猜測/);
  assert.throws(() => validateServoSafetyConfig({ ...servo, pressUs: 1200 }), /不可相同/);
  assert.throws(() => validateServoSafetyConfig({ ...servo, holdMs: 3000 }), /HOLD_MS/);

  const lightExec = createV1LightExecutor({ deviceId: 'light-01', now: () => 60001 });
  const simRejected = lightExec.receive({
    schema_version: 1, command_id: 'cmd-sim-light', device_id: 'light-01', session_id: 's-sim',
    trigger_seq: 2, source: 'simulated', device: 'servo', action: 'press_switch', value: 'press', timestamp_ms: 0,
  });
  assert.equal(simRejected.state.result, 'rejected');
  assert.equal(simRejected.state.error, 'SIMULATED_NOT_ALLOWED');
});

test('Pi 4 light-01 hardware driver 每次命令同步執行一次 servo_press.py，失敗不回報 applied', () => {
  const calls = [];
  let status = 0;
  const run = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status, stdout: '', stderr: status ? '按壓失敗：GPIO busy\n' : '' }; };
  const driver = createHardwareServoDriver(
    { pin: '13', restUs: '1200', pressUs: '1900', holdMs: '400', settleMs: '1000', powerVerified: 'true' },
    { python: 'python3', run },
  );
  assert.equal(driver.observation, 'servo_commanded');
  const exec = createV1LightExecutor({ deviceId: 'light-01', driver, now: () => 1 });
  const cmd = (n) => ({
    schema_version: 1, command_id: `cmd-hw-${n}`, device_id: 'light-01', session_id: 's-hw',
    trigger_seq: n, source: 'vision', device: 'servo', action: 'press_switch', value: 'press', timestamp_ms: 0,
  });

  const ok = exec.receive(cmd(1));
  assert.equal(ok.state.result, 'applied');
  assert.equal(ok.state.observation, 'servo_commanded');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'python3');
  assert.match(calls[0].args[0], /iot[\\/]servo_press\.py$/);
  assert.deepEqual(calls[0].args.slice(1), ['--execute', '--gpio', '13', '--rest-us', '1200', '--press-us', '1900', '--hold-ms', '400', '--settle-ms', '1000']);
  assert.ok(calls[0].opts.timeout >= 2400);

  assert.equal(exec.receive(cmd(1)).duplicate, true);
  assert.equal(calls.length, 1, '重複命令不可再按一次');

  status = 1;
  const failed = exec.receive(cmd(2));
  assert.equal(failed.state.result, 'failed');
  assert.equal(failed.state.error, 'DRIVER_FAILURE');
  assert.match(failed.error, /GPIO busy/);
});

test('Pi 4 music-01 模擬執行端：短按播／暫停、長按切歌、去重、退役 session 與拒收 simulated', async () => {
  const { receiver, setClock } = fixture();
  const musicExec = createV1MusicExecutor({ deviceId: 'music-01', now: () => 70001 });
  const ready = receiver.receiveHello(makeHello()).ready;
  receiver.receiveAck({
    schema_version: 1, device_id: 'desk-01', session_id: 'vision-sess-1',
    source: 'vision', handshake_nonce: ready.handshake_nonce, timestamp_ms: 1,
  });
  receiver.receiveTouch(makeTouch('hover', 1));

  // 1. 短按放開 -> musicCommand (play_pause) -> musicExec 回報 playing=true -> receiver 接受 PASS
  receiver.receiveTouch(makeTouch('touch_down', 2, { zone: 'right', press_id: 1 }));
  setClock(500);
  const up1 = receiver.receiveTouch(makeTouch('touch_up', 3, { zone: 'right', press_id: 1 }));
  assert.equal(up1.musicCommand.device_id, 'music-01');
  assert.equal(up1.musicCommand.device, 'music');
  assert.equal(up1.musicCommand.action, 'play_pause');
  assert.equal(up1.musicCommand.value, 'trigger');

  const applied1 = await musicExec.receive(up1.musicCommand);
  assert.equal(applied1.state.result, 'applied');
  assert.equal(applied1.state.reported_state.playing, true);
  assert.equal(applied1.state.reported_state.track, 'sim-track-01.mp3');
  const stateRes1 = receiver.receiveState(applied1.state);
  assert.equal(stateRes1.verdict, 'PASS');
  assert.equal(receiver.snapshot().musicState.playing, true);

  // 同 command_id 重送只回快取，不再次切換暫停
  const dup = await musicExec.receive(up1.musicCommand);
  assert.equal(dup.duplicate, true);
  assert.equal(musicExec.snapshot().executions, 1);

  // 2. 長按達 3000ms -> sweep 發送 next_track -> musicExec 切到第 2 首且維持播放
  setClock(2000);
  receiver.receiveTouch(makeTouch('touch_down', 4, { zone: 'right', press_id: 2 }));
  setClock(5000);
  const next = receiver.sweep();
  assert.equal(next.musicCommand.action, 'next_track');
  const applied2 = await musicExec.receive(next.musicCommand);
  assert.equal(applied2.state.result, 'applied');
  assert.equal(applied2.state.reported_state.action, 'next_track');
  assert.equal(applied2.state.reported_state.playing, true);
  assert.equal(applied2.state.reported_state.track, 'sim-track-02.mp3');
  assert.equal(receiver.receiveState(applied2.state).verdict, 'PASS');
  assert.equal(receiver.snapshot().musicState.track, 'sim-track-02.mp3');

  // 3. 安全閘門：預設拒收 simulated；同 command_id 換內容拒收
  const simRej = await musicExec.receive({ ...up1.musicCommand, command_id: 'cmd-sim-m', source: 'simulated', trigger_seq: 99 });
  assert.equal(simRej.state.result, 'rejected');
  assert.equal(simRej.state.error, 'SIMULATED_NOT_ALLOWED');
  const conflict = await musicExec.receive({ ...up1.musicCommand, action: 'next_track' });
  assert.equal(conflict.state.result, 'rejected');
  assert.equal(conflict.state.error, 'COMMAND_ID_CONFLICT');
});

test('Pi 4 music-01 mpv driver 參數建構、音檔掃描、IPC 播放／切歌與 audio_commanded 驗證', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-music-test-'));
  try {
    assert.throws(() => listAudioTracks(dir), /沒有可播放的音訊檔/);
    writeFileSync(join(dir, '02-second.mp3'), '');
    writeFileSync(join(dir, '01-first.wav'), '');
    writeFileSync(join(dir, 'notes.txt'), '');
    writeFileSync(join(dir, '.hidden.mp3'), '');
    const tracks = listAudioTracks(dir);
    assert.deepEqual(tracks.map(t => t.name), ['01-first.wav', '02-second.mp3']);

    assert.equal(validateMusicVolume(''), 80);
    assert.equal(validateMusicVolume('65'), 65);
    assert.throws(() => validateMusicVolume('120'), /0～100/);

    const args = buildMpvArgs({ tracks, socketPath: '/tmp/test.sock', audioDevice: 'alsa/plughw:CARD=Headphones', volume: 75 });
    assert.ok(args.includes('--audio-device=alsa/plughw:CARD=Headphones'));
    assert.ok(args.includes('--volume=75'));
    assert.ok(args.includes('--pause'));
    assert.ok(args.includes('--loop-playlist=inf'));

    // Mock mpv spawn & IPC
    let paused = true;
    let trackIdx = 0;
    const ipcLog = [];
    let killed = false;
    const fakeProc = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      kill() { killed = true; this.emit('exit', 0, 'SIGTERM'); },
    });
    const driver = createMpvMusicDriver(
      { musicDir: dir, audioDevice: 'alsa/plughw:CARD=Headphones', volume: 80, socketPath: join(dir, 'mpv.sock') },
      {
        spawnProcess: () => fakeProc,
        ipc: async (_sock, cmd) => {
          ipcLog.push(cmd);
          if (cmd[0] === 'cycle' && cmd[1] === 'pause') { paused = !paused; return null; }
          if (cmd[0] === 'playlist-next') { trackIdx = (trackIdx + 1) % tracks.length; return null; }
          if (cmd[0] === 'set_property' && cmd[1] === 'pause') { paused = cmd[2]; return null; }
          if (cmd[0] === 'get_property' && cmd[1] === 'pause') return paused;
          if (cmd[0] === 'get_property' && cmd[1] === 'filename') return tracks[trackIdx].name;
          if (cmd[0] === 'quit') return null;
          throw new Error(`unexpected ipc: ${cmd}`);
        },
        sleep: async () => {},
      },
    );

    await driver.start();
    const exec = createV1MusicExecutor({ deviceId: 'music-01', driver, now: () => 80001 });
    const cmd1 = {
      schema_version: 1, command_id: 'cmd-mpv-1', device_id: 'music-01', session_id: 's-mpv',
      trigger_seq: 1, source: 'vision', device: 'music', action: 'play_pause', value: 'trigger', timestamp_ms: 0,
    };
    const r1 = await exec.receive(cmd1);
    assert.equal(r1.state.result, 'applied');
    assert.equal(r1.state.observation, 'audio_commanded');
    assert.equal(r1.state.reported_state.playing, true);
    assert.equal(r1.state.reported_state.track, '01-first.wav');

    const cmd2 = { ...cmd1, command_id: 'cmd-mpv-2', trigger_seq: 2, action: 'next_track' };
    const r2 = await exec.receive(cmd2);
    assert.equal(r2.state.result, 'applied');
    assert.equal(r2.state.reported_state.playing, true);
    assert.equal(r2.state.reported_state.track, '02-second.mp3');

    await driver.stop();
    assert.equal(killed, true);
    assert.ok(ipcLog.some(c => c[0] === 'playlist-next'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

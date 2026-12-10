// Formal v1 session handshake (draft s1) + v2 touch event validation/mapping
// (light-01 MG996R press_switch & music_control short/long press) + command tracking core.
// Hardware-independent and cross-machine clock-skew safe (uses receiver monotonic clock only).
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_LONG_PRESS_MS,
  VALID_ACTIONS,
  assertButtonsConfig,
  assertTouchEventV2,
  findButtonByZone,
  hasExactFields,
} from '../simulation.mjs';

const helloFields = ['schema_version', 'device_id', 'session_id', 'source', 'mode', 'timestamp_ms'];
const readyFields = ['schema_version', 'device_id', 'session_id', 'source', 'handshake_nonce', 'expires_in_ms', 'timestamp_ms'];
const ackFields = ['schema_version', 'device_id', 'session_id', 'source', 'handshake_nonce', 'timestamp_ms'];
const commandFields = ['schema_version', 'command_id', 'device_id', 'session_id',
  'trigger_seq', 'source', 'device', 'action', 'value', 'timestamp_ms'];
const stateFields = ['schema_version', 'command_id', 'device_id', 'session_id',
  'source', 'result', 'reported_state', 'observation', 'error', 'timestamp_ms'];
const VALID_OBSERVATIONS = new Set(['simulation', 'gpio_commanded', 'servo_commanded', 'audio_commanded']);
const ACTIONS = new Set(VALID_ACTIONS);

const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };

function checkSource(source, allowSimulated) {
  requireValue(source === 'vision' || source === 'simulated', '無效 source');
  if (source === 'simulated' && !allowSimulated) {
    const err = new Error('正式接收端預設拒絕模擬來源 (SIMULATED_NOT_ALLOWED)');
    err.code = 'SIMULATED_NOT_ALLOWED';
    throw err;
  }
}

export function assertV2TouchEvent(event, { allowSimulated = false } = {}) {
  assertTouchEventV2(event);
  checkSource(event.source, allowSimulated);
}

export function assertHandshakeHello(msg, { allowSimulated = false } = {}) {
  requireValue(hasExactFields(msg, helloFields), 'hello 欄位不符');
  requireValue(msg.schema_version === 1, '無效版本');
  requireValue(nonEmpty(msg.device_id) && nonEmpty(msg.session_id), '無效 device_id 或 session_id');
  checkSource(msg.source, allowSimulated);
  requireValue(['surface_touch', 'pinch'].includes(msg.mode), '無效 mode');
  requireValue(Number.isSafeInteger(msg.timestamp_ms) && msg.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertHandshakeReady(msg, { allowSimulated = false } = {}) {
  requireValue(hasExactFields(msg, readyFields), 'ready 欄位不符');
  requireValue(msg.schema_version === 1, '無效版本');
  requireValue(nonEmpty(msg.device_id) && nonEmpty(msg.session_id) && nonEmpty(msg.handshake_nonce), '無效識別欄位');
  checkSource(msg.source, allowSimulated);
  requireValue(Number.isSafeInteger(msg.expires_in_ms) && msg.expires_in_ms >= 1000 && msg.expires_in_ms <= 30000, '無效 expires_in_ms');
  requireValue(Number.isSafeInteger(msg.timestamp_ms) && msg.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertHandshakeAck(msg, { allowSimulated = false } = {}) {
  requireValue(hasExactFields(msg, ackFields), 'ack 欄位不符');
  requireValue(msg.schema_version === 1, '無效版本');
  requireValue(nonEmpty(msg.device_id) && nonEmpty(msg.session_id) && nonEmpty(msg.handshake_nonce), '無效識別欄位');
  checkSource(msg.source, allowSimulated);
  requireValue(Number.isSafeInteger(msg.timestamp_ms) && msg.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertV1Command(command, { allowSimulated = false } = {}) {
  requireValue(hasExactFields(command, commandFields), 'command 欄位不符');
  requireValue(command.schema_version === 1, '無效版本');
  for (const field of ['command_id', 'device_id', 'session_id']) {
    requireValue(nonEmpty(command[field]), `無效 ${field}`);
  }
  checkSource(command.source, allowSimulated);
  requireValue(Number.isSafeInteger(command.trigger_seq) && command.trigger_seq >= 1, '無效 trigger_seq');
  requireValue(Number.isSafeInteger(command.timestamp_ms) && command.timestamp_ms >= 0, '無效 timestamp_ms');
  if (command.device === 'led') {
    requireValue(command.action === 'set', 'LED 僅支援 set');
    requireValue(typeof command.value === 'boolean', 'LED value 必須為布林值');
  } else if (command.device === 'servo') {
    requireValue(command.action === 'press_switch', 'Servo 僅支援 press_switch');
    requireValue(command.value === 'press', 'Servo press_switch 的 value 必須為 press');
  } else if (command.device === 'music') {
    requireValue(command.action === 'play_pause' || command.action === 'next_track', 'Music 僅支援 play_pause 或 next_track');
    requireValue(command.value === 'trigger', 'Music value 必須為 trigger');
  } else {
    throw new Error('不支援的 device 類型（僅支援 led、servo 或 music）');
  }
}

export function assertV1State(state, { allowSimulated = false, device = 'led' } = {}) {
  requireValue(hasExactFields(state, stateFields), 'state 欄位不符');
  requireValue(state.schema_version === 1, '無效版本');
  for (const field of ['command_id', 'device_id', 'session_id']) {
    requireValue(nonEmpty(state[field]), `無效 ${field}`);
  }
  checkSource(state.source, allowSimulated);
  requireValue(['applied', 'rejected', 'failed'].includes(state.result), '無效 result');
  requireValue(VALID_OBSERVATIONS.has(state.observation), '無效 observation（僅接受 simulation、gpio_commanded、servo_commanded 或 audio_commanded）');
  requireValue(Number.isSafeInteger(state.timestamp_ms) && state.timestamp_ms >= 0, '無效 timestamp_ms');
  if (device === 'servo') {
    requireValue(hasExactFields(state.reported_state, ['action']), '無效 Servo reported_state');
    requireValue(state.reported_state.action === null || state.reported_state.action === 'press_switch', '無效 Servo action 狀態');
    if (state.result === 'applied') {
      requireValue(state.reported_state.action === 'press_switch' && state.error === null, 'applied 須回報 action=press_switch 且 error 為 null');
    } else {
      requireValue(nonEmpty(state.error), 'rejected／failed 必須提供錯誤代碼');
    }
    return;
  }
  if (device === 'music') {
    requireValue(hasExactFields(state.reported_state, ['action', 'playing', 'track']), '無效 Music reported_state');
    requireValue(
      state.reported_state.action === null
        || state.reported_state.action === 'play_pause'
        || state.reported_state.action === 'next_track',
      '無效 Music action 狀態',
    );
    requireValue(state.reported_state.playing === null || typeof state.reported_state.playing === 'boolean', '無效 Music playing 狀態');
    requireValue(state.reported_state.track === null || typeof state.reported_state.track === 'string', '無效 Music track 狀態');
    if (state.result === 'applied') {
      requireValue(
        (state.reported_state.action === 'play_pause' || state.reported_state.action === 'next_track')
          && typeof state.reported_state.playing === 'boolean'
          && state.error === null,
        'applied 須回報 action、布林 playing 且 error 為 null',
      );
    } else {
      requireValue(nonEmpty(state.error), 'rejected／failed 必須提供錯誤代碼');
    }
    return;
  }
  requireValue(hasExactFields(state.reported_state, ['led']), '無效 reported_state');
  requireValue(state.reported_state.led === null || typeof state.reported_state.led === 'boolean', '無效 LED 狀態');
  if (state.result === 'applied') {
    requireValue(typeof state.reported_state.led === 'boolean' && state.error === null, 'applied 須有確定狀態且 error 為 null');
  } else {
    requireValue(nonEmpty(state.error), 'rejected／failed 必須提供錯誤代碼');
  }
}

export function assertV1Pair(command, state, options = {}) {
  assertV1Command(command, options);
  assertV1State(state, { ...options, device: command.device });
  for (const field of ['command_id', 'device_id', 'session_id', 'source']) {
    requireValue(command[field] === state[field], `回報 ${field} 不符合原命令`);
  }
  if (state.result === 'applied') {
    if (command.device === 'servo' || command.device === 'music') {
      requireValue(state.reported_state.action === command.action, `回報 ${command.device} action 與命令不符`);
    } else {
      requireValue(state.reported_state.led === command.value, '回報狀態與命令值不符');
    }
  }
}

export function createV1Receiver(buttons, {
  deviceId = 'desk-01',
  lightDeviceId = 'light-01',
  musicDeviceId = 'music-01',
  allowSimulated = false,
  pressIndicator = true,
  handshakeTtlMs = 5000,
  commandTimeoutMs = 2000,
  maxRetiredSessions = 256,
  maxCommands = 256,
  monotonicNow = () => performance.now(),
  timestampNow = Date.now,
  newId = randomUUID,
} = {}) {
  assertButtonsConfig({ schema_version: 2, buttons });
  let currentButtons = buttons;
  let online = false;
  let pendingHandshake = null;
  let active = null;
  let pendingCommand = null;
  let led = null;
  let lastLightCommandId = null;
  let lastMusicCommandId = null;
  let lastMusicAction = null;
  let musicState = { playing: null, track: null };
  const retiredSessions = new Set();
  const knownTriggers = new Map();
  const pendingMusicCommands = new Map();
  // 按下指示燈：desk-01 LED 在按壓期間亮、放開或取消時熄（與按鈕功能無關）。
  // indicatorOn 為最後一次送出的值；null 表示未知（啟動、離線或回報失敗後），下一筆觸控事件會先送熄。
  let indicatorOn = null;
  const pendingIndicatorCommands = new Map();

  const statusOf = (verdict, text) => ({
    fill: verdict === 'PASS' ? 'green' : verdict === 'FAIL' || verdict === 'REJECTED' ? 'red' : verdict === 'WAIT' ? 'blue' : 'grey',
    shape: 'ring',
    text,
  });

  const result = ({
    verdict,
    message,
    ready = null,
    command = null,
    lightCommand = null,
    musicCommand = null,
    musicAction = null,
    code = null,
  }) => ({
    verdict,
    code,
    message: `${verdict}: ${message}`,
    ready,
    command,
    lightCommand,
    musicCommand,
    musicAction,
    nodeStatus: statusOf(verdict, `${verdict}: ${message}`),
  });

  function buildMusicCommand(action, triggerSeq) {
    const musicCommand = {
      schema_version: 1,
      command_id: `cmd-${newId()}`,
      device_id: musicDeviceId,
      session_id: active.sessionId,
      trigger_seq: triggerSeq,
      source: active.source,
      device: 'music',
      action,
      value: 'trigger',
      timestamp_ms: timestampNow(),
    };
    if (pendingMusicCommands.size >= maxCommands) {
      const oldestKey = pendingMusicCommands.keys().next().value;
      pendingMusicCommands.delete(oldestKey);
    }
    pendingMusicCommands.set(musicCommand.command_id, musicCommand);
    return musicCommand;
  }

  function attachIndicator(res, triggerSeq) {
    if (!pressIndicator || !active) return res;
    const desired = active.press !== null;
    if (desired === indicatorOn) return res;
    const command = {
      schema_version: 1,
      command_id: `cmd-${newId()}`,
      device_id: deviceId,
      session_id: active.sessionId,
      trigger_seq: triggerSeq,
      source: active.source,
      device: 'led',
      action: 'set',
      value: desired,
      timestamp_ms: timestampNow(),
    };
    if (pendingIndicatorCommands.size >= maxCommands) {
      pendingIndicatorCommands.delete(pendingIndicatorCommands.keys().next().value);
    }
    pendingIndicatorCommands.set(command.command_id, command);
    indicatorOn = desired;
    return { ...res, command };
  }

  function clearExpiredHandshake() {
    if (pendingHandshake && monotonicNow() >= pendingHandshake.expiresAt) {
      pendingHandshake = null;
    }
  }

  function checkMusicLongPress() {
    if (!online || !active || !active.press) return null;
    const { press } = active;
    if (press.action !== 'music_control' || press.longPressFired) return null;
    if (monotonicNow() - press.startedAt >= press.longPressMs) {
      press.longPressFired = true;
      const musicAction = {
        type: 'next_track',
        device_id: deviceId,
        session_id: active.sessionId,
        source: active.source,
        zone: press.zone,
        press_id: press.pressId,
        trigger_seq: press.triggerSeq,
        timestamp_ms: timestampNow(),
      };
      const musicCommand = buildMusicCommand('next_track', press.triggerSeq);
      lastMusicAction = musicAction;
      return result({
        verdict: 'PASS',
        code: 'MUSIC_NEXT_TRACK',
        musicCommand,
        musicAction,
        message: `音樂鍵長按達 ${press.longPressMs} ms，立即切下一首 (zone=${press.zone}, press_id=${press.pressId}, ${musicCommand.command_id})`,
      });
    }
    return null;
  }

  function expireCommand() {
    clearExpiredHandshake();
    if (pendingCommand && monotonicNow() >= pendingCommand.deadline) {
      const { command } = pendingCommand;
      pendingCommand = null;
      if (command.device === 'led') led = null;
      return result({ verdict: 'FAIL', code: 'COMMAND_TIMEOUT', message: `回報逾時，設備狀態未知 (${command.command_id})` });
    }
    return null;
  }

  function clearSessionState() {
    if (active) retiredSessions.add(active.sessionId);
    pendingHandshake = null;
    active = null;
    pendingCommand = null;
    pendingMusicCommands.clear();
    pendingIndicatorCommands.clear();
    indicatorOn = null;
    led = null;
  }

  // receiveTouch 驗證通過後套用事件；回傳結果，再由 attachIndicator 依按壓狀態補上指示燈命令。
  function applyTouch(event, modeChanged) {
    if (modeChanged) {
      active.mode = event.mode;
      active.armed = false;
      active.press = null;
    }

    if (event.event === 'tracking_lost') {
      active.armed = false;
      active.press = null;
      return result({ verdict: 'INFO', message: '追蹤遺失，已取消按壓與長按計時' });
    }

    if (event.event === 'touch_up') {
      const longTriggered = checkMusicLongPress();
      const finished = active.press;
      active.press = null;
      active.armed = true;
      if (longTriggered) return longTriggered;
      if (finished.action === 'music_control') {
        if (finished.longPressFired) {
          return result({ verdict: 'INFO', message: '本次長按已切歌，放開不再切換播放／暫停' });
        }
        const musicAction = {
          type: 'play_pause',
          device_id: deviceId,
          session_id: active.sessionId,
          source: active.source,
          zone: finished.zone,
          press_id: finished.pressId,
          trigger_seq: event.seq,
          timestamp_ms: timestampNow(),
        };
        const musicCommand = buildMusicCommand('play_pause', event.seq);
        lastMusicAction = musicAction;
        return result({
          verdict: 'PASS',
          code: 'MUSIC_PLAY_PAUSE',
          musicCommand,
          musicAction,
          message: `音樂鍵短按放開，切換播放／暫停 (zone=${finished.zone}, press_id=${finished.pressId}, ${musicCommand.command_id})`,
        });
      }
      return result({ verdict: 'INFO', message: '已釋放按壓' });
    }

    if (event.event === 'hover') {
      if (!active.press) {
        active.armed = true;
        return result({ verdict: 'INFO', message: '更新游標／已建立追蹤' });
      }
      const longTriggered = checkMusicLongPress();
      return longTriggered ?? result({ verdict: 'INFO', message: '按壓中更新游標' });
    }

    // touch_down
    if (!active.armed) {
      return result({ verdict: 'REJECTED', code: 'NOT_ARMED', message: '尚未建立追蹤或尚未解除原按壓' });
    }

    active.lastPressId = event.press_id;
    const button = findButtonByZone(currentButtons, event.zone);
    if (!button) {
      active.press = {
        pressId: event.press_id, zone: event.zone, action: null,
        triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: false,
      };
      return result({ verdict: 'INFO', code: 'UNKNOWN_ZONE', message: `找不到 zone 設定 (${event.zone})` });
    }
    if (!button.enabled) {
      active.press = {
        pressId: event.press_id, zone: event.zone, action: null,
        triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: false,
      };
      return result({ verdict: 'INFO', code: 'BUTTON_DISABLED', message: `按鈕停用 (${button.zone})` });
    }
    if (!ACTIONS.has(button.action)) {
      active.press = {
        pressId: event.press_id, zone: event.zone, action: null,
        triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: false,
      };
      return result({ verdict: 'INFO', code: 'UNSUPPORTED_ACTION', message: `不支援的動作 (${button.action})` });
    }

    if (button.action === 'music_control') {
      const longPressMs = Number.isSafeInteger(button.long_press_ms) && button.long_press_ms > 0
        ? button.long_press_ms
        : DEFAULT_LONG_PRESS_MS;
      active.press = {
        pressId: event.press_id,
        zone: event.zone,
        action: 'music_control',
        triggerSeq: event.seq,
        startedAt: monotonicNow(),
        longPressMs,
        longPressFired: false,
      };
      return result({
        verdict: 'INFO',
        code: 'MUSIC_HOLDING',
        message: `音樂鍵按住中（達 ${longPressMs} ms 切下一首，短按放開播／暫停）`,
      });
    }

    // light_toggle: send one press_switch command to light-01 without storing lamp state.
    active.press = {
      pressId: event.press_id,
      zone: event.zone,
      action: 'light_toggle',
      triggerSeq: event.seq,
      startedAt: monotonicNow(),
      longPressMs: 0,
      longPressFired: true,
    };
    const triggerKey = JSON.stringify([deviceId, active.sessionId, event.seq]);
    if (knownTriggers.has(triggerKey)) {
      return result({ verdict: 'REJECTED', code: 'TRIGGER_ALREADY_USED', message: '重複觸發序號' });
    }
    if (pendingCommand) {
      return result({ verdict: 'FAIL', code: 'COMMAND_IN_FLIGHT', message: '上一筆命令尚未回報，這次未發送' });
    }
    if (knownTriggers.size >= maxCommands) {
      return result({ verdict: 'FAIL', code: 'CACHE_FULL', message: '命令紀錄已滿，請重啟接收端' });
    }

    const lightCommand = {
      schema_version: 1,
      command_id: `cmd-${newId()}`,
      device_id: lightDeviceId,
      session_id: active.sessionId,
      trigger_seq: event.seq,
      source: active.source,
      device: 'servo',
      action: 'press_switch',
      value: 'press',
      timestamp_ms: timestampNow(),
    };
    knownTriggers.set(triggerKey, lightCommand.command_id);
    pendingCommand = { command: lightCommand, deadline: monotonicNow() + commandTimeoutMs };
    return result({
      verdict: 'WAIT',
      lightCommand,
      message: `等待 ${lightDeviceId} 按壓開關回報 (${lightCommand.command_id})`,
    });
  }

  return {
    setButtons(nextButtons) {
      assertButtonsConfig({ schema_version: 2, buttons: nextButtons });
      currentButtons = nextButtons;
    },

    snapshot: () => ({
      online,
      deviceId,
      lightDeviceId,
      musicDeviceId,
      allowSimulated,
      pressIndicator,
      indicatorOn,
      activeSessionId: active?.sessionId ?? null,
      activeSource: active?.source ?? null,
      pendingHandshakeSessionId: pendingHandshake?.sessionId ?? null,
      pendingCommandId: pendingCommand?.command.command_id ?? null,
      pressedZone: active?.press?.zone ?? null,
      pressId: active?.press?.pressId ?? null,
      led,
      lastLightCommandId,
      lastMusicCommandId,
      lastMusicAction,
      musicState: { ...musicState },
      retiredCount: retiredSessions.size,
    }),

    connectionChanged(connected) {
      const wasOnline = online;
      online = connected === true;
      if (!online) {
        clearSessionState();
        return result({
          verdict: wasOnline ? 'FAIL' : 'INFO',
          code: 'MQTT_OFFLINE',
          message: 'MQTT 離線，已撤銷現行 session 與按壓狀態',
        });
      }
      return result({
        verdict: 'INFO',
        message: `MQTT 已連線，等待 s1 握手並接收 v2 觸控 (${allowSimulated ? '測試模式允許 simulated' : '僅接受 vision'})`,
      });
    },

    receiveHello(hello, { retain = false } = {}) {
      clearExpiredHandshake();
      if (!online) return result({ verdict: 'REJECTED', code: 'MQTT_OFFLINE', message: 'MQTT 尚未連線' });
      if (retain) return result({ verdict: 'REJECTED', code: 'RETAINED_NOT_ALLOWED', message: '拒絕 retained hello' });
      try { assertHandshakeHello(hello, { allowSimulated }); }
      catch (err) { return result({ verdict: 'REJECTED', code: err.code ?? 'INVALID_HELLO', message: err.message }); }
      if (hello.device_id !== deviceId) return result({ verdict: 'REJECTED', code: 'WRONG_DEVICE', message: '不是目前桌面' });
      if (retiredSessions.has(hello.session_id)) {
        return result({ verdict: 'REJECTED', code: 'SESSION_RETIRED', message: '舊 session 已退役，拒絕重用' });
      }
      if (active && active.sessionId === hello.session_id) {
        return result({ verdict: 'REJECTED', code: 'SESSION_ALREADY_ACTIVE', message: '此 session 已在運作中' });
      }
      if (retiredSessions.size >= maxRetiredSessions) {
        return result({ verdict: 'REJECTED', code: 'SESSION_LIMIT_REACHED', message: 'session 紀錄已滿，請重啟接收端' });
      }
      const nonce = `nonce-${newId()}`;
      pendingHandshake = {
        sessionId: hello.session_id,
        source: hello.source,
        mode: hello.mode,
        nonce,
        expiresAt: monotonicNow() + handshakeTtlMs,
      };
      const ready = {
        schema_version: 1,
        device_id: deviceId,
        session_id: hello.session_id,
        source: hello.source,
        handshake_nonce: nonce,
        expires_in_ms: handshakeTtlMs,
        timestamp_ms: timestampNow(),
      };
      return result({
        verdict: 'WAIT',
        ready,
        message: `已回覆 ready，等待 ack (${hello.session_id})`,
      });
    },

    receiveAck(ack, { retain = false } = {}) {
      if (!online) return result({ verdict: 'REJECTED', code: 'MQTT_OFFLINE', message: 'MQTT 尚未連線' });
      if (retain) return result({ verdict: 'REJECTED', code: 'RETAINED_NOT_ALLOWED', message: '拒絕 retained ack' });
      try { assertHandshakeAck(ack, { allowSimulated }); }
      catch (err) { return result({ verdict: 'REJECTED', code: err.code ?? 'INVALID_ACK', message: err.message }); }
      if (ack.device_id !== deviceId) return result({ verdict: 'REJECTED', code: 'WRONG_DEVICE', message: '不是目前桌面' });
      if (!pendingHandshake) {
        return result({ verdict: 'REJECTED', code: 'NO_PENDING_HANDSHAKE', message: '沒有待確認的握手' });
      }
      if (monotonicNow() >= pendingHandshake.expiresAt) {
        pendingHandshake = null;
        return result({ verdict: 'REJECTED', code: 'HANDSHAKE_EXPIRED', message: '握手已逾時，請重新發送 hello' });
      }
      if (ack.session_id !== pendingHandshake.sessionId
          || ack.source !== pendingHandshake.source
          || ack.handshake_nonce !== pendingHandshake.nonce) {
        return result({ verdict: 'REJECTED', code: 'INVALID_HANDSHAKE_NONCE', message: 'ack 身分或 nonce 不符，維持原 session' });
      }
      if (active) retiredSessions.add(active.sessionId);
      active = {
        sessionId: pendingHandshake.sessionId,
        source: pendingHandshake.source,
        mode: pendingHandshake.mode,
        nonce: pendingHandshake.nonce,
        lastSeq: 0,
        lastPressId: 0,
        armed: false,
        press: null,
      };
      pendingHandshake = null;
      pendingCommand = null;
      return result({
        verdict: 'INFO',
        code: 'SESSION_ACTIVE',
        message: `正式 session 已啟用 (${active.sessionId}, source=${active.source})`,
      });
    },

    receiveTouch(event, { retain = false } = {}) {
      const expired = expireCommand();
      if (expired) return expired;
      if (!online) return result({ verdict: 'REJECTED', code: 'MQTT_OFFLINE', message: 'MQTT 離線' });
      if (retain) return result({ verdict: 'REJECTED', code: 'RETAINED_NOT_ALLOWED', message: '拒絕 retained 觸控事件' });
      try { assertV2TouchEvent(event, { allowSimulated }); }
      catch (err) { return result({ verdict: 'REJECTED', code: err.code ?? 'INVALID_EVENT', message: err.message }); }
      if (event.device_id !== deviceId) return result({ verdict: 'REJECTED', code: 'WRONG_DEVICE', message: '不是目前桌面' });
      if (!active) return result({ verdict: 'REJECTED', code: 'NO_ACTIVE_SESSION', message: '尚未完成 session 握手' });
      if (event.session_id !== active.sessionId) {
        return result({ verdict: 'REJECTED', code: 'SESSION_NOT_ACTIVE', message: '非現行已握手 session，拒收事件' });
      }
      if (event.source !== active.source) {
        return result({ verdict: 'REJECTED', code: 'SOURCE_MISMATCH', message: '事件來源與握手來源不符' });
      }
      if (event.seq <= active.lastSeq) {
        return result({ verdict: 'REJECTED', code: 'DUPLICATE_OR_OUT_OF_ORDER', message: '重複或倒序 seq' });
      }

      const modeChanged = active.mode !== event.mode;
      const effectivePress = modeChanged ? null : active.press;

      if (event.event === 'touch_down') {
        if (effectivePress !== null) {
          return result({ verdict: 'REJECTED', code: 'ALREADY_PRESSED', message: '前一次按壓尚未結束，拒絕重複 touch_down' });
        }
        if (event.press_id <= active.lastPressId) {
          return result({ verdict: 'REJECTED', code: 'INVALID_PRESS_ID', message: 'press_id 必須嚴格遞增' });
        }
      } else if (event.event === 'touch_up') {
        if (!effectivePress || event.press_id !== effectivePress.pressId || event.zone !== effectivePress.zone) {
          return result({ verdict: 'REJECTED', code: 'PRESS_MISMATCH', message: 'touch_up 與進行中的 press_id 或 zone 不符' });
        }
      } else if (event.event === 'tracking_lost') {
        const expectedPressId = effectivePress ? effectivePress.pressId : null;
        if (event.press_id !== expectedPressId) {
          return result({ verdict: 'REJECTED', code: 'PRESS_MISMATCH', message: 'tracking_lost 的 press_id 與進行中按壓不符' });
        }
      }

      active.lastSeq = event.seq;
      return attachIndicator(applyTouch(event, modeChanged), event.seq);
    },

    receiveState(state, { retain = false } = {}) {
      const expired = expireCommand();
      if (expired) return expired;
      if (retain || !state || typeof state !== 'object') return null;

      if (state.device_id === musicDeviceId) {
        const musicCmd = pendingMusicCommands.get(state.command_id);
        if (!musicCmd || state.session_id !== musicCmd.session_id || state.source !== musicCmd.source) {
          return null;
        }
        pendingMusicCommands.delete(state.command_id);
        try { assertV1Pair(musicCmd, state, { allowSimulated }); }
        catch (err) {
          return result({ verdict: 'FAIL', code: 'INVALID_STATE', message: `音樂回報格式／狀態錯誤：${err.message}` });
        }
        if (state.result !== 'applied') {
          return result({ verdict: 'FAIL', code: state.error, message: `${musicCmd.device_id} 音樂端${state.result === 'rejected' ? '拒絕' : '失敗'}：${state.error}` });
        }
        lastMusicCommandId = state.command_id;
        musicState = { playing: state.reported_state.playing, track: state.reported_state.track };
        const stateText = musicState.playing ? '播放中' : '已暫停';
        const trackText = musicState.track ? ` · ${musicState.track}` : '';
        return result({
          verdict: 'PASS',
          message: `${musicCmd.device_id} 已執行 ${musicCmd.action}（${stateText}${trackText}，${state.observation}，${state.command_id}）`,
        });
      }

      if (state.device_id === deviceId && pendingIndicatorCommands.has(state.command_id)) {
        const ledCmd = pendingIndicatorCommands.get(state.command_id);
        if (state.session_id !== ledCmd.session_id || state.source !== ledCmd.source) return null;
        pendingIndicatorCommands.delete(state.command_id);
        try { assertV1Pair(ledCmd, state, { allowSimulated }); }
        catch (err) {
          led = null;
          indicatorOn = null;
          return result({ verdict: 'FAIL', code: 'INVALID_STATE', message: `指示燈回報格式／狀態錯誤：${err.message}` });
        }
        led = state.reported_state.led;
        if (state.result !== 'applied') {
          indicatorOn = null;
          return result({ verdict: 'FAIL', code: state.error, message: `${deviceId} 指示燈${state.result === 'rejected' ? '拒絕' : '失敗'}：${state.error}` });
        }
        return result({ verdict: 'PASS', message: `按下指示燈已${led ? '亮' : '熄'} (${state.observation}，${state.command_id})` });
      }

      if (!pendingCommand) return null;
      const cmd = pendingCommand.command;
      if (state.command_id !== cmd.command_id || state.device_id !== cmd.device_id
          || state.session_id !== cmd.session_id || state.source !== cmd.source) {
        return null;
      }
      try { assertV1Pair(cmd, state, { allowSimulated }); }
      catch (err) {
        pendingCommand = null;
        if (cmd.device === 'led') led = null;
        return result({ verdict: 'FAIL', code: 'INVALID_STATE', message: `回報格式／狀態錯誤：${err.message}` });
      }
      pendingCommand = null;
      if (cmd.device === 'servo') {
        if (state.result !== 'applied') {
          return result({ verdict: 'FAIL', code: state.error, message: `${cmd.device_id} 執行端${state.result === 'rejected' ? '拒絕' : '失敗'}：${state.error}` });
        }
        lastLightCommandId = state.command_id;
        return result({
          verdict: 'PASS',
          message: `${cmd.device_id} 已完成按壓開關 (${state.observation}，${state.command_id})`,
        });
      }
      led = state.reported_state.led;
      if (state.result !== 'applied') {
        return result({ verdict: 'FAIL', code: state.error, message: `執行端${state.result === 'rejected' ? '拒絕' : '失敗'}：${state.error}` });
      }
      return result({
        verdict: 'PASS',
        message: `LED 已${led ? '開' : '關'} (${state.observation}，${state.command_id})`,
      });
    },

    sweep() {
      const music = checkMusicLongPress();
      if (music) return music;
      return expireCommand();
    },
  };
}

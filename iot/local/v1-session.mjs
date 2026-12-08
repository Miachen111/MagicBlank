// v1 formal session handshake (draft s1) + dual-device mapping (desk-01 LED & light-01 Servo) + command tracking core.
// Hardware-independent and cross-machine clock-skew safe (uses receiver monotonic clock only).
import { randomUUID } from 'node:crypto';
import { hitTest } from '../simulation.mjs';

const touchFields = ['schema_version', 'device_id', 'session_id', 'seq', 'timestamp_ms',
  'source', 'mode', 'event', 'x', 'y', 'distance_mm', 'confidence'];
const helloFields = ['schema_version', 'device_id', 'session_id', 'source', 'mode', 'timestamp_ms'];
const readyFields = ['schema_version', 'device_id', 'session_id', 'source', 'handshake_nonce', 'expires_in_ms', 'timestamp_ms'];
const ackFields = ['schema_version', 'device_id', 'session_id', 'source', 'handshake_nonce', 'timestamp_ms'];
const commandFields = ['schema_version', 'command_id', 'device_id', 'session_id',
  'trigger_seq', 'source', 'device', 'action', 'value', 'timestamp_ms'];
const stateFields = ['schema_version', 'command_id', 'device_id', 'session_id',
  'source', 'result', 'reported_state', 'observation', 'error', 'timestamp_ms'];
const VALID_OBSERVATIONS = new Set(['simulation', 'gpio_commanded']);

const finite = (value, max = Infinity) => typeof value === 'number'
  && Number.isFinite(value) && value >= 0 && value <= max;
const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
const hasFields = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };

function checkSource(source, allowSimulated) {
  requireValue(source === 'vision' || source === 'simulated', '無效 source');
  if (source === 'simulated' && !allowSimulated) {
    const err = new Error('正式接收端預設拒絕模擬來源 (SIMULATED_NOT_ALLOWED)');
    err.code = 'SIMULATED_NOT_ALLOWED';
    throw err;
  }
}

export function assertV1TouchEvent(event, { allowSimulated = false } = {}) {
  requireValue(hasFields(event, touchFields), '觸控事件欄位不符 v1');
  requireValue(event.schema_version === 1, '無效 schema_version');
  requireValue(nonEmpty(event.device_id) && nonEmpty(event.session_id), '無效 device_id 或 session_id');
  requireValue(Number.isSafeInteger(event.seq) && event.seq >= 1, '無效 seq');
  requireValue(Number.isSafeInteger(event.timestamp_ms) && event.timestamp_ms >= 0, '無效 timestamp_ms');
  checkSource(event.source, allowSimulated);
  requireValue(['surface_touch', 'pinch'].includes(event.mode), '無效 mode');
  requireValue(['hover', 'touch_down', 'touch_up', 'tracking_lost'].includes(event.event), '無效 event');
  if (event.event === 'tracking_lost') {
    requireValue(['x', 'y', 'distance_mm', 'confidence'].every(key => event[key] === null), 'tracking_lost 必須清空量測欄位');
    return;
  }
  requireValue(finite(event.x, 1) && finite(event.y, 1), '無效座標');
  requireValue(event.confidence === null || finite(event.confidence, 1), '無效 confidence');
  requireValue(event.distance_mm === null || finite(event.distance_mm), '無效 distance_mm');
  requireValue(!(event.mode === 'surface_touch' && event.event === 'touch_down' && event.distance_mm === null),
    'surface_touch 的 touch_down 必須有有效 distance_mm');
}

export function assertHandshakeHello(msg, { allowSimulated = false } = {}) {
  requireValue(hasFields(msg, helloFields), 'hello 欄位不符');
  requireValue(msg.schema_version === 1, '無效版本');
  requireValue(nonEmpty(msg.device_id) && nonEmpty(msg.session_id), '無效 device_id 或 session_id');
  checkSource(msg.source, allowSimulated);
  requireValue(['surface_touch', 'pinch'].includes(msg.mode), '無效 mode');
  requireValue(Number.isSafeInteger(msg.timestamp_ms) && msg.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertHandshakeReady(msg, { allowSimulated = false } = {}) {
  requireValue(hasFields(msg, readyFields), 'ready 欄位不符');
  requireValue(msg.schema_version === 1, '無效版本');
  requireValue(nonEmpty(msg.device_id) && nonEmpty(msg.session_id) && nonEmpty(msg.handshake_nonce), '無效識別欄位');
  checkSource(msg.source, allowSimulated);
  requireValue(Number.isSafeInteger(msg.expires_in_ms) && msg.expires_in_ms >= 1000 && msg.expires_in_ms <= 30000, '無效 expires_in_ms');
  requireValue(Number.isSafeInteger(msg.timestamp_ms) && msg.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertHandshakeAck(msg, { allowSimulated = false } = {}) {
  requireValue(hasFields(msg, ackFields), 'ack 欄位不符');
  requireValue(msg.schema_version === 1, '無效版本');
  requireValue(nonEmpty(msg.device_id) && nonEmpty(msg.session_id) && nonEmpty(msg.handshake_nonce), '無效識別欄位');
  checkSource(msg.source, allowSimulated);
  requireValue(Number.isSafeInteger(msg.timestamp_ms) && msg.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertV1Command(command, { allowSimulated = false } = {}) {
  requireValue(hasFields(command, commandFields), 'command 欄位不符');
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
    requireValue(command.action === 'set_preset', 'Servo 僅支援 set_preset');
    requireValue(nonEmpty(command.value), 'Servo preset 名稱不可為空');
  } else {
    throw new Error('不支援的 device 類型（僅支援 led 或 servo）');
  }
}

export function assertV1State(state, { allowSimulated = false, device = 'led' } = {}) {
  requireValue(hasFields(state, stateFields), 'state 欄位不符');
  requireValue(state.schema_version === 1, '無效版本');
  for (const field of ['command_id', 'device_id', 'session_id']) {
    requireValue(nonEmpty(state[field]), `無效 ${field}`);
  }
  checkSource(state.source, allowSimulated);
  requireValue(['applied', 'rejected', 'failed'].includes(state.result), '無效 result');
  requireValue(VALID_OBSERVATIONS.has(state.observation), '無效 observation（僅接受 simulation 或 gpio_commanded）');
  requireValue(Number.isSafeInteger(state.timestamp_ms) && state.timestamp_ms >= 0, '無效 timestamp_ms');
  if (device === 'servo') {
    requireValue(hasFields(state.reported_state, ['preset']), '無效 Servo reported_state');
    requireValue(state.reported_state.preset === null || nonEmpty(state.reported_state.preset), '無效 Servo preset 狀態');
    if (state.result === 'applied') {
      requireValue(nonEmpty(state.reported_state.preset) && state.error === null, 'applied 須有確定 preset 且 error 為 null');
    } else {
      requireValue(nonEmpty(state.error), 'rejected／failed 必須提供錯誤代碼');
    }
    return;
  }
  requireValue(hasFields(state.reported_state, ['led']), '無效 reported_state');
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
    if (command.device === 'servo') {
      requireValue(state.reported_state.preset === command.value, '回報 Servo preset 與命令值不符');
    } else {
      requireValue(state.reported_state.led === command.value, '回報狀態與命令值不符');
    }
  }
}

export function createV1Receiver(buttons, {
  deviceId = 'desk-01',
  lightDeviceId = 'light-01',
  allowSimulated = false,
  handshakeTtlMs = 5000,
  commandTimeoutMs = 2000,
  maxRetiredSessions = 256,
  maxCommands = 256,
  monotonicNow = () => performance.now(),
  timestampNow = Date.now,
  newId = randomUUID,
} = {}) {
  let online = false;
  let pendingHandshake = null;
  let active = null;
  let pendingCommand = null;
  let led = null;
  let lightPreset = null;
  const retiredSessions = new Set();
  const knownTriggers = new Map();

  const statusOf = (verdict, text) => ({
    fill: verdict === 'PASS' ? 'green' : verdict === 'FAIL' || verdict === 'REJECTED' ? 'red' : verdict === 'WAIT' ? 'blue' : 'grey',
    shape: 'ring',
    text,
  });

  const result = ({ verdict, message, ready = null, command = null, lightCommand = null, code = null }) => ({
    verdict,
    code,
    message: `${verdict}: ${message}`,
    ready,
    command,
    lightCommand,
    nodeStatus: statusOf(verdict, `${verdict}: ${message}`),
  });

  function clearExpiredHandshake() {
    if (pendingHandshake && monotonicNow() >= pendingHandshake.expiresAt) {
      pendingHandshake = null;
    }
  }

  function expireCommand() {
    clearExpiredHandshake();
    if (pendingCommand && monotonicNow() >= pendingCommand.deadline) {
      const { command } = pendingCommand;
      pendingCommand = null;
      if (command.device === 'servo') lightPreset = null;
      else led = null;
      return result({ verdict: 'FAIL', code: 'COMMAND_TIMEOUT', message: `回報逾時，設備狀態未知 (${command.command_id})` });
    }
    return null;
  }

  function clearSessionState() {
    if (active) retiredSessions.add(active.sessionId);
    pendingHandshake = null;
    active = null;
    pendingCommand = null;
    led = null;
    lightPreset = null;
  }

  return {
    snapshot: () => ({
      online,
      deviceId,
      lightDeviceId,
      allowSimulated,
      activeSessionId: active?.sessionId ?? null,
      activeSource: active?.source ?? null,
      pendingHandshakeSessionId: pendingHandshake?.sessionId ?? null,
      pendingCommandId: pendingCommand?.command.command_id ?? null,
      pressedId: active?.pressedId ?? null,
      led,
      lightPreset,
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
        message: `MQTT 已連線，等待 v1 握手 (${allowSimulated ? '測試模式允許 simulated' : '僅接受 vision'})`,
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
        armed: false,
        pressed: false,
        pressedId: null,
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
      try { assertV1TouchEvent(event, { allowSimulated }); }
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
      active.lastSeq = event.seq;
      if (active.mode !== event.mode) {
        active.mode = event.mode;
        active.armed = false;
        active.pressed = false;
        active.pressedId = null;
      }
      if (event.event === 'tracking_lost') {
        active.armed = false;
        active.pressed = false;
        active.pressedId = null;
        return result({ verdict: 'INFO', message: '追蹤遺失，已取消按壓' });
      }
      if (event.event === 'touch_up') {
        active.pressed = false;
        active.pressedId = null;
        active.armed = true;
        return result({ verdict: 'INFO', message: '已釋放按壓' });
      }
      if (event.event === 'hover') {
        if (!active.pressed) active.armed = true;
        return result({ verdict: 'INFO', message: '更新游標／已建立追蹤' });
      }
      if (!active.armed || active.pressed) {
        return result({ verdict: 'REJECTED', code: 'NOT_ARMED', message: '尚未建立追蹤或尚未解除原按壓' });
      }
      active.pressed = true;
      const button = hitTest(buttons, event.x, event.y);
      if (!button) return result({ verdict: 'INFO', message: '按下於按鈕區域外' });
      if (!button.enabled) return result({ verdict: 'INFO', code: 'BUTTON_DISABLED', message: `按鈕停用 (${button.id})` });
      if (!['led_on', 'led_off', 'servo_preset'].includes(button.action)) {
        return result({ verdict: 'INFO', code: 'UNSUPPORTED_ACTION', message: `不支援的動作 (${button.action})` });
      }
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
      active.pressedId = button.id;

      if (button.action === 'servo_preset') {
        const lightCommand = {
          schema_version: 1,
          command_id: `cmd-${newId()}`,
          device_id: lightDeviceId,
          session_id: active.sessionId,
          trigger_seq: event.seq,
          source: active.source,
          device: 'servo',
          action: 'set_preset',
          value: 'default',
          timestamp_ms: timestampNow(),
        };
        knownTriggers.set(triggerKey, lightCommand.command_id);
        pendingCommand = { command: lightCommand, deadline: monotonicNow() + commandTimeoutMs };
        return result({
          verdict: 'WAIT',
          lightCommand,
          message: `等待 ${lightDeviceId} Servo 回報 (${lightCommand.command_id})`,
        });
      }

      const command = {
        schema_version: 1,
        command_id: `cmd-${newId()}`,
        device_id: deviceId,
        session_id: active.sessionId,
        trigger_seq: event.seq,
        source: active.source,
        device: 'led',
        action: 'set',
        value: button.action === 'led_on',
        timestamp_ms: timestampNow(),
      };
      knownTriggers.set(triggerKey, command.command_id);
      pendingCommand = { command, deadline: monotonicNow() + commandTimeoutMs };
      return result({
        verdict: 'WAIT',
        command,
        message: `等待 LED ${command.value ? '開' : '關'}回報 (${command.command_id})`,
      });
    },

    receiveState(state, { retain = false } = {}) {
      const expired = expireCommand();
      if (expired) return expired;
      if (!pendingCommand || retain || !state || typeof state !== 'object') return null;
      const cmd = pendingCommand.command;
      if (state.command_id !== cmd.command_id || state.device_id !== cmd.device_id
          || state.session_id !== cmd.session_id || state.source !== cmd.source) {
        return null;
      }
      try { assertV1Pair(cmd, state, { allowSimulated }); }
      catch (err) {
        pendingCommand = null;
        if (cmd.device === 'servo') lightPreset = null;
        else led = null;
        return result({ verdict: 'FAIL', code: 'INVALID_STATE', message: `回報格式／狀態錯誤：${err.message}` });
      }
      pendingCommand = null;
      if (cmd.device === 'servo') {
        lightPreset = state.reported_state.preset;
        if (state.result !== 'applied') {
          return result({ verdict: 'FAIL', code: state.error, message: `${cmd.device_id} 執行端${state.result === 'rejected' ? '拒絕' : '失敗'}：${state.error}` });
        }
        return result({
          verdict: 'PASS',
          message: `${cmd.device_id} Servo preset=${lightPreset} (${state.observation}，${state.command_id})`,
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

    sweep: expireCommand,
  };
}

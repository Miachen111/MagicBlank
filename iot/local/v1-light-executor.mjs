// v1 Pi 4 (light-01) MG996R light-switch executor skeleton.
// Presses the toggle switch and returns to neutral; does not store lamp on/off state.
// Hardware Servo driver strictly requires verified angles, hold duration, and explicit power safety sign-off.
import { assertV1Command } from './v1-session.mjs';

export function createSimulationServoDriver() {
  let lastAction = null;
  return {
    observation: 'simulation',
    getLastAction: () => lastAction,
    pressSwitch() {
      lastAction = 'press_switch';
      return { action: lastAction, observation: 'simulation' };
    },
  };
}

export function validateServoSafetyConfig(config = {}) {
  const pin = Number(config.pin);
  const minAngle = Number(config.minAngle);
  const maxAngle = Number(config.maxAngle);
  const neutralAngle = Number(config.neutralAngle);
  const pressAngle = Number(config.pressAngle);
  const holdMs = Number(config.holdMs);
  const powerVerified = config.powerVerified === true || config.powerVerified === 'true';

  if (!powerVerified) {
    throw new Error(
      '尚未確認 Pi 4 (light-01) MG996R 供電安全（GHOSTTOUCH_SERVO_POWER_VERIFIED 須為 true）。MG996R 堵轉電流標示 1.4A，請先完成獨立供電或負載測試再啟用實體馬達。',
    );
  }
  if (!Number.isInteger(pin) || pin < 0 || pin > 27) {
    throw new Error('無效 GHOSTTOUCH_SERVO_GPIO_PIN（規劃為 Pi 4 BCM GPIO13／實體 Pin 33）');
  }
  if (![minAngle, maxAngle, neutralAngle, pressAngle].every(Number.isFinite)
      || minAngle < 0 || maxAngle > 180 || minAngle >= maxAngle) {
    throw new Error('請先實測 MG996R 旋轉範圍並設定有效的 MIN/MAX/NEUTRAL/PRESS 角度（0～180），不可猜測');
  }
  if (neutralAngle < minAngle || neutralAngle > maxAngle || pressAngle < minAngle || pressAngle > maxAngle) {
    throw new Error('NEUTRAL 與 PRESS 角度必須落在 [MIN, MAX] 安全範圍內');
  }
  if (!Number.isInteger(holdMs) || holdMs < 50 || holdMs > 3000) {
    throw new Error('GHOSTTOUCH_SERVO_HOLD_MS 必須為 50～3000 ms 的整數');
  }
  return { pin, minAngle, maxAngle, neutralAngle, pressAngle, holdMs, powerVerified: true };
}

export function createHardwareServoDriver(config = {}) {
  const safe = validateServoSafetyConfig(config);
  throw new Error(
    `Pi 4 (light-01) MG996R 參數已通過檢查（GPIO${safe.pin}, ${safe.neutralAngle}°→${safe.pressAngle}°, ${safe.holdMs}ms），但尚未綁定實機 PWM 套件（請於實機確認 Pi 4 OS 與 PWM 驅動後接上實際呼叫）。`,
  );
}

export function createV1LightExecutor({
  deviceId = 'light-01',
  allowSimulated = false,
  driver = createSimulationServoDriver(),
  maxCommands = 256,
  now = Date.now,
} = {}) {
  if (!Number.isInteger(maxCommands) || maxCommands < 1) throw new Error('maxCommands 必須為正整數');
  let executions = 0;
  let activeSession = null;
  const retiredSessions = new Set();
  const cache = new Map();
  const triggerIds = new Map();
  const clone = value => structuredClone(value);

  function report(command, result, error = null, actionState = driver.getLastAction()) {
    return {
      schema_version: 1,
      command_id: command.command_id,
      device_id: command.device_id,
      session_id: command.session_id,
      source: command.source,
      result,
      reported_state: { action: actionState },
      observation: driver.observation,
      error,
      timestamp_ms: now(),
    };
  }

  return {
    snapshot: () => ({
      lastAction: driver.getLastAction(),
      observation: driver.observation,
      executions,
      activeSession,
      cachedCommands: cache.size,
      allowSimulated,
    }),

    receive(command, { retain = false } = {}) {
      if (retain) return { state: null, ignored: '拒絕 retained 動作命令' };
      try {
        assertV1Command(command, { allowSimulated });
        if (command.device !== 'servo') throw new Error('light-01 執行端只接受 device=servo');
      } catch (err) {
        if (err.code === 'SIMULATED_NOT_ALLOWED' && command && typeof command === 'object'
            && typeof command.command_id === 'string' && command.device_id === deviceId
            && typeof command.session_id === 'string') {
          return { state: report(command, 'rejected', 'SIMULATED_NOT_ALLOWED', null), executed: false };
        }
        return { state: null, ignored: err.message };
      }
      if (command.device_id !== deviceId) return { state: null, ignored: '不是目前電燈控制端' };
      if (retiredSessions.has(command.session_id)) {
        return { state: report(command, 'rejected', 'SESSION_RETIRED', null), executed: false };
      }
      const fingerprint = JSON.stringify(Object.keys(command).sort().map(key => [key, command[key]]));
      const existing = cache.get(command.command_id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          return { state: report(command, 'rejected', 'COMMAND_ID_CONFLICT', null), executed: false };
        }
        return { state: clone(existing.state), duplicate: true, executed: false };
      }
      const trigger = JSON.stringify([command.device_id, command.session_id, command.trigger_seq]);
      if (triggerIds.has(trigger)) {
        return { state: report(command, 'rejected', 'TRIGGER_ALREADY_USED', null), executed: false };
      }
      if (cache.size >= maxCommands) {
        return { state: report(command, 'rejected', 'CACHE_FULL', null), executed: false };
      }
      if (command.session_id !== activeSession) {
        if (activeSession !== null) retiredSessions.add(activeSession);
        activeSession = command.session_id;
      }
      try {
        driver.pressSwitch();
        executions++;
        const state = report(command, 'applied', null, 'press_switch');
        cache.set(command.command_id, { fingerprint, state: clone(state) });
        triggerIds.set(trigger, command.command_id);
        return { state, duplicate: false, executed: true };
      } catch (err) {
        const state = report(command, 'failed', 'DRIVER_FAILURE', null);
        cache.set(command.command_id, { fingerprint, state: clone(state) });
        triggerIds.set(trigger, command.command_id);
        return { state, duplicate: false, executed: false, error: err.message };
      }
    },
  };
}

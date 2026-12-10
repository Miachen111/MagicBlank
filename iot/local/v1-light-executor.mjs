// v1 Pi 4 (light-01) MG996R light-switch executor.
// Presses the toggle switch and returns to neutral; does not store lamp on/off state.
// Hardware Servo driver requires calibrated pulse widths (µs) and explicit power safety sign-off; it runs iot/servo_press.py.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

// 與 iot/servo_press.py 相同的保守上下限；實際起點／按壓脈寬須在 Pi 4 上目視校準後以環境變數提供。
export const SERVO_PULSE_LIMITS_US = Object.freeze([1000, 2000]);
export const SERVO_SEGMENT_LIMITS_MS = Object.freeze([100, 1000]);
const SERVO_SCRIPT = fileURLToPath(new URL('../servo_press.py', import.meta.url));

function inRange(value, [low, high]) {
  return Number.isFinite(value) && value >= low && value <= high;
}

export function validateServoSafetyConfig(config = {}) {
  const pin = Number(config.pin);
  const restUs = Number(config.restUs);
  const pressUs = Number(config.pressUs);
  const holdMs = Number(config.holdMs);
  const settleMs = Number(config.settleMs ?? 1000);
  const powerVerified = config.powerVerified === true || config.powerVerified === 'true';

  if (!powerVerified) {
    throw new Error(
      '尚未確認 Pi 4 (light-01) MG996R 供電安全（GHOSTTOUCH_SERVO_POWER_VERIFIED 須為 true）。MG996R 堵轉電流標示 1.4A，請先完成獨立供電並共地再啟用實體馬達。',
    );
  }
  if (!Number.isInteger(pin) || pin < 2 || pin > 27) {
    throw new Error('無效 GHOSTTOUCH_SERVO_GPIO_PIN（Pi 4 BCM 編號，目前接 GPIO13／實體 Pin 33）');
  }
  if (!inRange(restUs, SERVO_PULSE_LIMITS_US) || !inRange(pressUs, SERVO_PULSE_LIMITS_US)) {
    throw new Error(`請先實測並設定 GHOSTTOUCH_SERVO_REST_US／PRESS_US（${SERVO_PULSE_LIMITS_US.join('～')} µs），不可猜測`);
  }
  if (restUs === pressUs) throw new Error('REST_US 與 PRESS_US 不可相同');
  if (!inRange(holdMs, SERVO_SEGMENT_LIMITS_MS) || !inRange(settleMs, SERVO_SEGMENT_LIMITS_MS)) {
    throw new Error(`GHOSTTOUCH_SERVO_HOLD_MS／SETTLE_MS 必須介於 ${SERVO_SEGMENT_LIMITS_MS.join('～')} ms`);
  }
  return { pin, restUs, pressUs, holdMs, settleMs, powerVerified: true };
}

// 每次 pressSwitch 同步執行一次 servo_press.py，等脈波送完才回報；
// 期間其他命令排在 MQTT 佇列，依序各按一次，不會同時驅動馬達。
export function createHardwareServoDriver(config = {}, { python = config.python ?? 'python3', run = spawnSync } = {}) {
  const safe = validateServoSafetyConfig(config);
  const args = [
    SERVO_SCRIPT, '--execute', '--gpio', String(safe.pin),
    '--rest-us', String(safe.restUs), '--press-us', String(safe.pressUs),
    '--hold-ms', String(safe.holdMs), '--settle-ms', String(safe.settleMs),
  ];
  const timeoutMs = 2 * safe.settleMs + safe.holdMs + 5000;
  let lastAction = null;
  return {
    observation: 'servo_commanded',
    config: safe,
    getLastAction: () => lastAction,
    pressSwitch() {
      const result = run(python, args, { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGINT' });
      if (result.error) throw new Error(`無法執行 servo_press.py：${result.error.message}`);
      if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || '').trim().split('\n').pop();
        throw new Error(`servo_press.py 失敗（exit ${result.status ?? result.signal}）：${detail}`);
      }
      lastAction = 'press_switch';
      return { action: lastAction, observation: 'servo_commanded' };
    },
  };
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

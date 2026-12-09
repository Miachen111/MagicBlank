// v1 LED executor core with pluggable simulation and Pi 5 libgpiod (gpioset) driver boundary.
import { execFileSync } from 'node:child_process';
import { assertV1Command } from './v1-session.mjs';

const CHIP_PATTERN = /^gpiochip[0-9]{1,2}$/;

export function createSimulationLedDriver() {
  let state = false;
  return {
    observation: 'simulation',
    getLed: () => state,
    setLed(value) {
      state = Boolean(value);
      return { led: state, observation: 'simulation' };
    },
  };
}

// Pi 5 uses the RP1 I/O chip (incompatible with legacy RPi.GPIO).
// This adapter invokes system `gpioset` (libgpiod v1 or v2) with explicit chip/pin configuration.
// Never guesses chip name or pin number; never claims optical verification (reports gpio_commanded).
export function createGpiodLedDriver({
  chip,
  pin,
  activeHigh = true,
  apiVersion = 'v2',
  execRunner = (cmd, args) => execFileSync(cmd, args, { stdio: 'pipe', timeout: 2000 }),
} = {}) {
  const cleanChip = typeof chip === 'string' ? chip.trim() : '';
  const parsedPin = Number(pin);
  if (!CHIP_PATTERN.test(cleanChip)) {
    throw new Error(
      `尚未指定有效的 GHOSTTOUCH_GPIO_CHIP（目前=${cleanChip || '未設定'}）。請在 Pi 5 執行 gpiodetect 確認 gpiochip0 或 gpiochip4 後再設定，不可猜測。`,
    );
  }
  if (!Number.isInteger(parsedPin) || parsedPin < 0 || parsedPin > 27) {
    throw new Error(
      `尚未指定有效的 GHOSTTOUCH_LED_GPIO_PIN（目前=${pin ?? '未設定'}，規劃為 BCM 17／實體 Pin 11），不可猜測腳位。`,
    );
  }
  if (!['v1', 'v2'].includes(apiVersion)) {
    throw new Error('GHOSTTOUCH_GPIOD_API 必須是 v1 或 v2（請於 Pi 5 執行 gpioset --version 確認）');
  }
  let state = null;
  return {
    observation: 'gpio_commanded',
    getLed: () => state,
    setLed(value) {
      const logical = Boolean(value);
      const level = activeHigh ? (logical ? 1 : 0) : (logical ? 0 : 1);
      // gpiod v2: gpioset -c gpiochip4 -t0 17=1  (single-shot exit after setting line)
      // gpiod v1: gpioset gpiochip4 17=1
      const args = apiVersion === 'v2'
        ? ['-c', cleanChip, '-t0', `${parsedPin}=${level}`]
        : [cleanChip, `${parsedPin}=${level}`];
      execRunner('gpioset', args);
      state = logical;
      return { led: state, observation: 'gpio_commanded' };
    },
  };
}

export function createHardwareLedDriver(config = {}) {
  return createGpiodLedDriver(config);
}

export function createV1Executor({
  deviceId = 'desk-01',
  allowSimulated = false,
  driver = createSimulationLedDriver(),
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

  function report(command, result, error = null) {
    return {
      schema_version: 1,
      command_id: command.command_id,
      device_id: command.device_id,
      session_id: command.session_id,
      source: command.source,
      result,
      reported_state: { led: driver.getLed() },
      observation: driver.observation,
      error,
      timestamp_ms: now(),
    };
  }

  return {
    snapshot: () => ({
      led: driver.getLed(),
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
        if (command.device !== 'led') throw new Error('LED 執行端只接受 device=led');
      } catch (err) {
        if (err.code === 'SIMULATED_NOT_ALLOWED' && command && typeof command === 'object'
            && typeof command.command_id === 'string' && command.device_id === deviceId
            && typeof command.session_id === 'string') {
          return { state: report(command, 'rejected', 'SIMULATED_NOT_ALLOWED'), executed: false };
        }
        return { state: null, ignored: err.message };
      }
      if (command.device_id !== deviceId) return { state: null, ignored: '不是目前桌面' };
      if (retiredSessions.has(command.session_id)) {
        return { state: report(command, 'rejected', 'SESSION_RETIRED'), executed: false };
      }
      const fingerprint = JSON.stringify(Object.keys(command).sort().map(key => [key, command[key]]));
      const existing = cache.get(command.command_id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          return { state: report(command, 'rejected', 'COMMAND_ID_CONFLICT'), executed: false };
        }
        return { state: clone(existing.state), duplicate: true, executed: false };
      }
      const trigger = JSON.stringify([command.device_id, command.session_id, command.trigger_seq]);
      if (triggerIds.has(trigger)) {
        return { state: report(command, 'rejected', 'TRIGGER_ALREADY_USED'), executed: false };
      }
      if (cache.size >= maxCommands) {
        return { state: report(command, 'rejected', 'CACHE_FULL'), executed: false };
      }
      if (command.session_id !== activeSession) {
        if (activeSession !== null) retiredSessions.add(activeSession);
        activeSession = command.session_id;
      }
      try {
        driver.setLed(command.value);
        executions++;
        const state = report(command, 'applied', null);
        cache.set(command.command_id, { fingerprint, state: clone(state) });
        triggerIds.set(trigger, command.command_id);
        return { state, duplicate: false, executed: true };
      } catch (err) {
        const state = {
          ...report(command, 'failed', 'DRIVER_FAILURE'),
          reported_state: { led: null },
        };
        cache.set(command.command_id, { fingerprint, state: clone(state) });
        triggerIds.set(trigger, command.command_id);
        return { state, duplicate: false, executed: false, error: err.message };
      }
    },
  };
}

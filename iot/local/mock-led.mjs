import { assertCommand } from './device-contract.mjs';

export function createMockLed({ deviceId, sessionId, now = Date.now, maxAgeMs = 5000,
  maxFutureSkewMs = 1000, maxCommands = 256, simulateFailure = false, followSimulatedSessions = false }) {
  if (!Number.isInteger(maxCommands) || maxCommands < 1) throw new Error('maxCommands 必須為正整數');
  let led = false;
  let executions = 0;
  const cache = new Map();
  const triggerIds = new Map();
  let activeSession = followSimulatedSessions ? null : sessionId;
  const retiredSessions = new Set();
  const clone = value => structuredClone(value);
  function report(command, result, error = null) {
    return { schema_version: 1, command_id: command.command_id, device_id: command.device_id,
      session_id: command.session_id, source: 'simulated', result,
      reported_state: { led }, observation: 'simulation', error, timestamp_ms: now() };
  }
  return {
    snapshot: () => ({ led, executions, cachedCommands: cache.size }),
    receive(command, { retain = false } = {}) {
      if (retain) return { state: null, ignored: '不接受 retained 初始訊息' };
      try { assertCommand(command); }
      catch (error) { return { state: null, ignored: error.message }; }
      if (command.device_id !== deviceId) return { state: null, ignored: '不是目前桌面' };
      if ((!followSimulatedSessions && command.session_id !== activeSession)
          || retiredSessions.has(command.session_id)) {
        return { state: report(command, 'rejected', 'SESSION_NOT_READY'), executed: false };
      }
      // Canonical field order: harmless JSON key-order changes do not create a conflict.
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
      const age = now() - command.timestamp_ms;
      if (age < -maxFutureSkewMs) return { state: report(command, 'rejected', 'COMMAND_TIME_INVALID'), executed: false };
      if (age > maxAgeMs) return { state: report(command, 'rejected', 'COMMAND_EXPIRED'), executed: false };
      // Fail closed at capacity: never evict an ID and accidentally execute its replay.
      if (cache.size >= maxCommands) return { state: report(command, 'rejected', 'CACHE_FULL'), executed: false };
      // Explicit operator-enabled, loopback simulation mode; not a formal ready handshake.
      // Switching sessions never revives a retired one. The 256-command bound also bounds this set.
      if (followSimulatedSessions && command.session_id !== activeSession) {
        if (activeSession !== null) retiredSessions.add(activeSession);
        activeSession = command.session_id;
      }
      if (!simulateFailure) { led = command.value; executions++; }
      const state = report(command, simulateFailure ? 'failed' : 'applied', simulateFailure ? 'SIMULATED_FAILURE' : null);
      cache.set(command.command_id, { fingerprint, state: clone(state) });
      triggerIds.set(trigger, command.command_id);
      return { state, duplicate: false, executed: !simulateFailure };
    },
  };
}

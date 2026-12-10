import { randomUUID } from 'node:crypto';
import { assertPair } from './device-contract.mjs';

export function createCommandTracker({ monotonicNow = () => performance.now(), timestampNow = Date.now,
  newId = randomUUID, timeoutMs = 2000, maxCommands = 256 } = {}) {
  let online = false;
  let pending = null;
  let led = null;
  const knownTriggers = new Map();
  const outcome = (verdict, message, command = null) => ({ command, verdict, message: `${verdict}: ${message}` });
  const triggerOf = value => JSON.stringify([value.device_id, value.session_id, value.seq]);
  function expire() {
    if (pending && monotonicNow() >= pending.deadline) {
      const id = pending.command.command_id;
      pending = null; led = null;
      return outcome('FAIL', `回報逾時，設備狀態未知 (${id})`);
    }
    return null;
  }
  function isValidMapped(mapped) {
    if (!mapped || mapped.source !== 'simulated' || mapped.device_id !== 'desk-01'
        || typeof mapped.session_id !== 'string' || !mapped.session_id.trim()
        || !Number.isSafeInteger(mapped.seq) || mapped.seq < 1 || mapped.executed !== false) {
      return false;
    }
    if (mapped.action === 'light_toggle') {
      return mapped.zone === 'left' || mapped.zone === 'right';
    }
    return ['led_on', 'led_off'].includes(mapped.action) && mapped.button_id === mapped.action;
  }
  return {
    snapshot: () => ({ online, led, pendingId: pending?.command.command_id ?? null }),
    reset() {
      pending = null; led = null;
      return online ? outcome('INFO', '新一輪模擬已準備，等待觸控') : outcome('FAIL', 'MQTT 尚未連線，無法接收回報');
    },
    connectionChanged(connected) {
      const interrupted = online && !connected;
      online = connected;
      if (!connected) { pending = null; led = null; }
      return outcome(interrupted ? 'FAIL' : 'INFO', connected ? 'MQTT 已連線，等待觸控' : 'MQTT 離線，設備狀態未知');
    },
    submit(mapped) {
      if (!online) return outcome('FAIL', 'MQTT 尚未連線，沒有發送命令');
      if (!isValidMapped(mapped)) {
        return outcome('FAIL', '映射資料無效，沒有發送命令');
      }
      const key = triggerOf(mapped);
      if (knownTriggers.has(key)) return null;
      const expired = expire();
      if (expired) return expired; // A new action is not silently combined with an earlier timeout.
      if (pending) return outcome('FAIL', '上一筆命令尚未回報，這次未發送');
      if (knownTriggers.size >= maxCommands) return outcome('FAIL', '命令紀錄已滿，請重新啟動本機練習');
      const nextValue = mapped.action === 'light_toggle' ? !(led === true) : mapped.action === 'led_on';
      const command = {
        schema_version: 1, command_id: `cmd-${newId()}`, device_id: mapped.device_id,
        session_id: mapped.session_id, trigger_seq: mapped.seq, source: 'simulated',
        device: 'led', action: 'set', value: nextValue, timestamp_ms: timestampNow(),
      };
      knownTriggers.set(key, command.command_id);
      pending = { command, deadline: monotonicNow() + timeoutMs };
      return outcome('WAIT', `等待模擬 LED ${command.value ? '開' : '關'}回報 (${command.command_id})`, command);
    },
    receive(state, { retain = false } = {}) {
      const expired = expire();
      if (expired) return expired;
      if (!pending || retain || !state || state.command_id !== pending.command.command_id
          || state.device_id !== pending.command.device_id || state.session_id !== pending.command.session_id
          || state.source !== pending.command.source) return null;
      try { assertPair(pending.command, state); }
      catch (error) {
        pending = null; led = null;
        return outcome('FAIL', `回報格式／狀態錯誤：${error.message}`);
      }
      pending = null;
      led = state.reported_state.led;
      if (state.result !== 'applied') return outcome('FAIL', `模擬執行端${state.result === 'rejected' ? '拒絕' : '失敗'}：${state.error}`);
      return outcome('PASS', `模擬 LED 已${led ? '開' : '關'}，收到匹配回報 (${state.command_id})`);
    },
    sweep: expire,
  };
}

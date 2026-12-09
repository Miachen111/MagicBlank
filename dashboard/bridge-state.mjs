// Client-side command/state judge for local Node-RED WebSocket bridge (draft d1, simulation only).
const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;

export function resolveBridgeUrl(search = '') {
  const params = new URLSearchParams(search);
  const raw = params.get('wsPort');
  let port = 1880;
  if (raw !== null && raw !== '') {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      throw new Error('wsPort 必須是 1024 到 65535 的整數');
    }
    port = parsed;
  }
  return `ws://127.0.0.1:${port}/ws/magicblank`;
}

export function createBridgeState({ now = () => performance.now(), timeoutMs = 2000 } = {}) {
  let pending = null;
  let led = null;
  let lastReport = '尚無本工作階段回報';

  function clearPendingToUnknown(reportText) {
    pending = null;
    led = null;
    lastReport = reportText;
    return { led, pendingId: null, reportText };
  }

  function sweep() {
    if (!pending || now() < pending.deadline) return null;
    const id = pending.command.command_id;
    const state = clearPendingToUnknown(`${id} · 回報逾時，設備狀態未知`);
    return { timedOut: true, verdict: 'FAIL', commandId: id, ...state };
  }

  return {
    snapshot: () => ({ led, pendingId: pending?.command.command_id ?? null, reportText: lastReport }),

    reset(reportText = '尚無本工作階段回報') {
      return clearPendingToUnknown(reportText);
    },

    disconnect(reportText = '連線中斷，設備狀態未知') {
      return clearPendingToUnknown(reportText);
    },

    onCommand(command) {
      if (!command || typeof command !== 'object' || command.schema_version !== 1
          || command.source !== 'simulated' || command.device !== 'led' || command.action !== 'set'
          || typeof command.value !== 'boolean' || !isNonEmptyString(command.command_id)
          || !isNonEmptyString(command.device_id) || !isNonEmptyString(command.session_id)) {
        return { accepted: false, reason: '命令格式不符合設備草案' };
      }
      pending = { command, deadline: now() + timeoutMs };
      lastReport = `${command.command_id} · 等待模擬回報`;
      return { accepted: true, verdict: 'WAIT', led, pendingId: command.command_id, reportText: lastReport };
    },

    onState(state) {
      const expired = sweep();
      if (expired) return { accepted: false, reason: '已逾時，忽略遲到回報', expired };
      if (!pending) return { accepted: false, reason: '無待回報命令，忽略遲到或舊回報' };
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        return { accepted: false, reason: '回報格式無效' };
      }
      const cmd = pending.command;
      if (state.command_id !== cmd.command_id || state.device_id !== cmd.device_id
          || state.session_id !== cmd.session_id || state.source !== cmd.source) {
        return { accepted: false, reason: '回報身分與待處理命令不符' };
      }
      if (state.schema_version !== 1 || state.observation !== 'simulation'
          || !state.reported_state || typeof state.reported_state !== 'object'
          || !(state.reported_state.led === null || typeof state.reported_state.led === 'boolean')) {
        const cleared = clearPendingToUnknown(`${cmd.command_id} · 回報欄位無效，設備狀態未知`);
        return { accepted: true, verdict: 'FAIL', ...cleared };
      }
      if (state.result === 'applied') {
        if (state.error !== null || state.reported_state.led !== cmd.value) {
          const cleared = clearPendingToUnknown(`${cmd.command_id} · 回報狀態與命令不符，設備狀態未知`);
          return { accepted: true, verdict: 'FAIL', ...cleared };
        }
        pending = null;
        led = state.reported_state.led;
        lastReport = `${cmd.command_id} · 模擬 LED 已${led ? '開' : '關'}`;
        return { accepted: true, verdict: 'PASS', led, pendingId: null, reportText: lastReport };
      }
      if ((state.result === 'rejected' || state.result === 'failed') && isNonEmptyString(state.error)) {
        pending = null;
        led = state.reported_state.led;
        const label = state.result === 'rejected' ? '拒絕' : '失敗';
        lastReport = `${cmd.command_id} · ${label}：${state.error}`;
        return { accepted: true, verdict: 'FAIL', led, pendingId: null, reportText: lastReport };
      }
      const cleared = clearPendingToUnknown(`${cmd.command_id} · 不合法的回報結果，設備狀態未知`);
      return { accepted: true, verdict: 'FAIL', ...cleared };
    },

    onTimeout() {
      const id = pending?.command.command_id ?? 'command';
      const state = clearPendingToUnknown(`${id} · 回報逾時，設備狀態未知`);
      return { timedOut: true, verdict: 'FAIL', commandId: id, ...state };
    },

    sweep,
  };
}

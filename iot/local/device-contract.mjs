// Prototype implementation of device draft d1; simulation only.
const commandFields = ['schema_version', 'command_id', 'device_id', 'session_id',
  'trigger_seq', 'source', 'device', 'action', 'value', 'timestamp_ms'];
const stateFields = ['schema_version', 'command_id', 'device_id', 'session_id',
  'source', 'result', 'reported_state', 'observation', 'error', 'timestamp_ms'];
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const hasFields = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));

function common(value, fields) {
  requireValue(hasFields(value, fields), '欄位不符合設備草案');
  requireValue(value.schema_version === 1 && value.source === 'simulated', '只接受 v1 simulated 草案');
  for (const field of ['command_id', 'device_id', 'session_id']) {
    requireValue(typeof value[field] === 'string' && value[field].trim().length > 0, `無效 ${field}`);
  }
  requireValue(Number.isSafeInteger(value.timestamp_ms) && value.timestamp_ms >= 0, '無效 timestamp_ms');
}

export function assertCommand(value) {
  common(value, commandFields);
  requireValue(Number.isSafeInteger(value.trigger_seq) && value.trigger_seq > 0, '無效 trigger_seq');
  requireValue(value.device === 'led' && value.action === 'set', '只接受 LED set');
  requireValue(typeof value.value === 'boolean', 'value 必須為布林值');
}

export function assertState(value) {
  common(value, stateFields);
  requireValue(['applied', 'rejected', 'failed'].includes(value.result), '無效 result');
  requireValue(value.observation === 'simulation', '只接受模擬狀態');
  requireValue(hasFields(value.reported_state, ['led']), '無效 reported_state');
  requireValue(value.reported_state.led === null || typeof value.reported_state.led === 'boolean', '無效 LED 狀態');
  if (value.result === 'applied') {
    requireValue(typeof value.reported_state.led === 'boolean' && value.error === null, '成功回報需要明確狀態且沒有錯誤');
  } else {
    requireValue(typeof value.error === 'string' && value.error.trim().length > 0, '失敗／拒絕需要錯誤代碼');
  }
}

export function assertPair(command, state) {
  assertCommand(command); assertState(state);
  for (const field of ['command_id', 'device_id', 'session_id', 'source']) {
    requireValue(command[field] === state[field], `回報 ${field} 不符合原命令`);
  }
  if (state.result === 'applied') {
    requireValue(state.reported_state.led === command.value, '回報狀態不符合命令');
  }
}

export function readLocalDeviceConfig(env = process.env) {
  const host = env.MQTT_HOST ?? '127.0.0.1';
  const port = Number(env.MQTT_PORT ?? 1883);
  const deviceId = env.GHOSTTOUCH_DEVICE_ID ?? 'desk-01';
  const sessionId = env.GHOSTTOUCH_MOCK_SESSION_ID ?? 'local-device-practice';
  requireValue(['127.0.0.1', 'localhost', '::1'].includes(host), '此模擬執行端只接受 loopback Broker');
  requireValue(Number.isInteger(port) && port > 0 && port <= 65535, '無效 MQTT_PORT');
  requireValue(/^[A-Za-z0-9_-]{1,64}$/.test(deviceId), 'device_id 只能包含英數、底線或連字號');
  requireValue(typeof sessionId === 'string' && sessionId.trim().length > 0, '無效模擬 session');
  const prefix = `ghosttouch/test/${deviceId}`;
  return { deviceId, sessionId, commandTopic: `${prefix}/command`, stateTopic: `${prefix}/state`,
    url: `mqtt://${host === '::1' ? '[::1]' : host}:${port}` };
}

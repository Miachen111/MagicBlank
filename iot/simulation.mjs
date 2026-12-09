// Browser-local teaching model only. This module has no transport or GPIO access.
const fields = ['schema_version', 'device_id', 'session_id', 'seq', 'timestamp_ms',
  'source', 'mode', 'event', 'x', 'y', 'distance_mm', 'confidence'];
const finite = (value, max = Infinity) => typeof value === 'number'
  && Number.isFinite(value) && value >= 0 && value <= max;

export function validateSimulatedEvent(event) {
  if (!event || typeof event !== 'object' || Object.keys(event).length !== fields.length
      || !fields.every(key => Object.hasOwn(event, key))) return false;
  if (event.schema_version !== 1 || event.source !== 'simulated'
      || !['surface_touch', 'pinch'].includes(event.mode)
      || !['hover', 'touch_down', 'touch_up', 'tracking_lost'].includes(event.event)
      || !['device_id', 'session_id'].every(key => typeof event[key] === 'string' && event[key].trim())
      || !Number.isSafeInteger(event.seq) || event.seq < 1
      || !Number.isSafeInteger(event.timestamp_ms) || event.timestamp_ms < 0) return false;
  if (event.event === 'tracking_lost') {
    return ['x', 'y', 'distance_mm', 'confidence'].every(key => event[key] === null);
  }
  return finite(event.x, 1) && finite(event.y, 1)
    && (event.confidence === null || finite(event.confidence, 1))
    && (event.distance_mm === null || finite(event.distance_mm))
    && !(event.mode === 'surface_touch' && event.event === 'touch_down' && event.distance_mm === null);
}

export function hitTest(buttons, x, y) {
  return buttons.find(button => x >= button.x_min && x < button.x_max
    && y >= button.y_min && y < button.y_max) ?? null;
}

export function createSimulation(buttons, deviceId, sessionId) {
  let lastSequence = 0;
  let mode = null;
  let armed = false;
  let pressed = false;
  let pressedId = null;
  return {
    receive(event) {
      if (!validateSimulatedEvent(event)) return { accepted: false, reason: '格式無效或不是模擬來源' };
      if (event.device_id !== deviceId || event.session_id !== sessionId) {
        return { accepted: false, reason: '不是目前模擬工作階段' };
      }
      if (event.seq <= lastSequence) return { accepted: false, reason: '重複或倒序事件' };
      lastSequence = event.seq;
      if (mode !== event.mode) { armed = false; pressed = false; pressedId = null; }
      mode = event.mode;
      const result = { accepted: true, pressedId, action: null, reason: '' };
      if (event.event === 'tracking_lost') {
        armed = false; pressed = false; pressedId = null;
      } else if (event.event === 'touch_up') {
        pressed = false; pressedId = null; armed = true;
      } else if (event.event === 'hover') {
        if (!pressed) armed = true;
      } else if (!armed || pressed) {
        result.reason = '尚未解除原按壓或尚未建立追蹤';
      } else {
        pressed = true;
        const button = hitTest(buttons, event.x, event.y);
        if (!button) result.reason = '按鈕區域外';
        else if (!button.enabled) result.reason = '按鈕停用';
        else if (!['led_on', 'led_off'].includes(button.action)) result.reason = '模擬器不支援此動作';
        else { pressedId = button.id; result.action = button.action; }
      }
      return { ...result, pressedId };
    },
  };
}

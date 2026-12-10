// Shared v2 touch-event validator, button config validator, and browser-local simulation model.
// No network transport or GPIO access.
export const TOUCH_V2_FIELDS = Object.freeze([
  'schema_version', 'device_id', 'session_id', 'seq', 'timestamp_ms',
  'source', 'mode', 'event', 'zone', 'press_id', 'x', 'y', 'height_px', 'confidence',
]);
export const VALID_ZONES = Object.freeze(['left', 'right']);
export const VALID_ACTIONS = Object.freeze(['light_toggle', 'music_control']);
export const DEFAULT_LONG_PRESS_MS = 3000;

const EVENTS = new Set(['hover', 'touch_down', 'touch_up', 'tracking_lost']);
const MODES = new Set(['surface_touch', 'pinch']);
const SOURCES = new Set(['vision', 'simulated']);
const ZONES = new Set(VALID_ZONES);
const ACTIONS = new Set(VALID_ACTIONS);

const nonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const isPositiveInt = value => Number.isSafeInteger(value) && value >= 1;
const isNonNegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const isUnitNumber = value => isFiniteNumber(value) && value >= 0 && value <= 1;

export function hasExactFields(value, fields) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length
    && fields.every(key => Object.hasOwn(value, key));
}

export function assertTouchEventV2(event, { allowSources = SOURCES } = {}) {
  if (!hasExactFields(event, TOUCH_V2_FIELDS)) throw new Error('觸控事件欄位不符 v2');
  if (event.schema_version !== 2) throw new Error('只接受觸控事件 schema_version === 2');
  if (!nonEmptyString(event.device_id) || !nonEmptyString(event.session_id)) {
    throw new Error('無效 device_id 或 session_id');
  }
  if (!isPositiveInt(event.seq)) throw new Error('無效 seq');
  if (!isNonNegativeInt(event.timestamp_ms)) throw new Error('無效 timestamp_ms');
  if (!allowSources.has(event.source)) throw new Error('無效 source');
  if (!MODES.has(event.mode)) throw new Error('無效 mode');
  if (!EVENTS.has(event.event)) throw new Error('無效 event');

  const { press_id: pressId, zone } = event;
  if (pressId !== null && !isPositiveInt(pressId)) throw new Error('無效 press_id');

  if (event.event === 'touch_down' || event.event === 'touch_up') {
    if (!ZONES.has(zone)) throw new Error('touch_down／touch_up 的 zone 必須為 left 或 right');
    if (pressId === null) throw new Error('touch_down／touch_up 必須帶正整數 press_id');
  } else {
    if (zone !== null) throw new Error('只有 touch_down／touch_up 可帶 zone');
  }

  if (event.event === 'hover' && pressId !== null) {
    throw new Error('hover 的 press_id 必須為 null');
  }

  if (event.event === 'tracking_lost') {
    if (!['x', 'y', 'height_px', 'confidence'].every(key => event[key] === null)) {
      throw new Error('tracking_lost 必須清空 x、y、height_px、confidence');
    }
  } else {
    if (!isUnitNumber(event.x) || !isUnitNumber(event.y)) throw new Error('無效座標');
  }

  if (event.height_px !== null && !isFiniteNumber(event.height_px)) {
    throw new Error('無效 height_px');
  }
  if (event.confidence !== null && !isUnitNumber(event.confidence)) {
    throw new Error('無效 confidence');
  }
}

export function validateTouchEvent(event) {
  try {
    assertTouchEventV2(event);
    return true;
  } catch {
    return false;
  }
}

export function validateSimulatedEvent(event) {
  try {
    assertTouchEventV2(event, { allowSources: new Set(['simulated']) });
    return true;
  } catch {
    return false;
  }
}

export function validateEventSequence(events) {
  if (!Array.isArray(events)) throw new Error('事件序列必須為陣列');
  const sessions = new Map();
  for (const event of events) {
    assertTouchEventV2(event);
    const key = JSON.stringify([event.device_id, event.session_id]);
    let state = sessions.get(key);
    if (!state) {
      state = { seq: 0, press: null, zone: null, lastPress: 0 };
      sessions.set(key, state);
    }
    if (!(event.seq > state.seq)) throw new Error('Sequence must increase');
    state.seq = event.seq;
    if (event.event === 'touch_down') {
      if (state.press !== null) throw new Error('touch_down while already pressed');
      if (!(event.press_id > state.lastPress)) throw new Error('press_id must increase');
      state.press = event.press_id;
      state.zone = event.zone;
      state.lastPress = event.press_id;
    } else if (event.event === 'touch_up') {
      if (event.press_id !== state.press || event.zone !== state.zone) {
        throw new Error('touch_up must match the active press_id and zone');
      }
      state.press = null;
      state.zone = null;
    } else if (event.event === 'tracking_lost') {
      if (event.press_id !== state.press) {
        throw new Error('tracking_lost must carry the active press_id or null');
      }
      state.press = null;
      state.zone = null;
    }
  }
}

export function assertButtonsConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('按鈕設定格式無效');
  }
  if (config.schema_version !== 2) throw new Error('按鈕設定只接受 schema_version === 2');
  const { buttons } = config;
  if (!Array.isArray(buttons) || buttons.length !== 2) {
    throw new Error('按鈕設定必須剛好包含兩個 zone');
  }
  const zones = buttons.map(button => (button && typeof button === 'object' ? button.zone : null)).sort();
  if (zones[0] !== 'left' || zones[1] !== 'right') {
    throw new Error('按鈕設定必須剛好覆蓋 left 與 right 各一次');
  }
  for (const button of buttons) {
    if (!nonEmptyString(button.label)) throw new Error('無效按鈕 label');
    if (!ACTIONS.has(button.action)) throw new Error(`按鈕動作不在白名單內：${button.action}`);
    if (typeof button.enabled !== 'boolean') throw new Error('無效 enabled 旗標');
    if (button.action === 'music_control') {
      if (!isPositiveInt(button.long_press_ms)) {
        throw new Error('music_control 必須設定正整數 long_press_ms');
      }
    }
  }
}

export function validateButtonsConfig(config) {
  try {
    assertButtonsConfig(config);
    return true;
  } catch {
    return false;
  }
}

export function findButtonByZone(buttons, zone) {
  if (!Array.isArray(buttons) || !ZONES.has(zone)) return null;
  return buttons.find(button => button && button.zone === zone) ?? null;
}

export function createSimulation(buttons, deviceId, sessionId, { monotonicNow = () => performance.now() } = {}) {
  let currentButtons = buttons;
  let lastSequence = 0;
  let lastPressId = 0;
  let mode = null;
  let armed = false;
  let activePress = null; // { pressId, zone, action, triggerSeq, startedAt, longPressMs, longPressFired }

  function checkLongPress() {
    if (!activePress || activePress.action !== 'music_control' || activePress.longPressFired) {
      return null;
    }
    if (monotonicNow() - activePress.startedAt >= activePress.longPressMs) {
      activePress.longPressFired = true;
      return {
        action: 'music_next',
        zone: activePress.zone,
        pressId: activePress.pressId,
        seq: activePress.triggerSeq,
      };
    }
    return null;
  }

  return {
    setButtons(nextButtons) {
      currentButtons = nextButtons;
    },

    snapshot: () => ({
      armed,
      pressedZone: activePress?.zone ?? null,
      pressId: activePress?.pressId ?? null,
      longPressProgress: activePress && activePress.action === 'music_control'
        ? Math.min(1, Math.max(0, (monotonicNow() - activePress.startedAt) / activePress.longPressMs))
        : null,
      longPressFired: activePress?.longPressFired ?? false,
    }),

    tick() {
      const triggered = checkLongPress();
      if (!triggered) return null;
      return {
        accepted: true,
        pressedZone: activePress?.zone ?? null,
        pressId: activePress?.pressId ?? null,
        action: triggered.action,
        zone: triggered.zone,
        seq: triggered.seq,
        reason: '長按達門檻，立即切下一首',
      };
    },

    receive(event) {
      if (!validateSimulatedEvent(event)) return { accepted: false, reason: '格式無效或不是模擬來源' };
      if (event.device_id !== deviceId || event.session_id !== sessionId) {
        return { accepted: false, reason: '不是目前模擬工作階段' };
      }
      if (event.seq <= lastSequence) return { accepted: false, reason: '重複或倒序事件' };

      const modeChanged = mode !== null && mode !== event.mode;
      const effectivePress = modeChanged ? null : activePress;

      if (event.event === 'touch_down') {
        if (effectivePress !== null) {
          return { accepted: false, reason: '前一次按壓尚未結束，拒絕重複 touch_down' };
        }
        if (event.press_id <= lastPressId) {
          return { accepted: false, reason: 'press_id 必須嚴格遞增' };
        }
      } else if (event.event === 'touch_up') {
        if (!effectivePress || event.press_id !== effectivePress.pressId || event.zone !== effectivePress.zone) {
          return { accepted: false, reason: 'touch_up 與進行中的 press_id 或 zone 不符' };
        }
      } else if (event.event === 'tracking_lost') {
        const expectedPressId = effectivePress ? effectivePress.pressId : null;
        if (event.press_id !== expectedPressId) {
          return { accepted: false, reason: 'tracking_lost 的 press_id 與進行中按壓不符' };
        }
      }

      lastSequence = event.seq;
      if (modeChanged) {
        armed = false;
        activePress = null;
      }
      mode = event.mode;

      const result = {
        accepted: true,
        pressedZone: activePress?.zone ?? null,
        pressId: activePress?.pressId ?? null,
        action: null,
        zone: null,
        reason: '',
      };

      if (event.event === 'tracking_lost') {
        armed = false;
        activePress = null;
        result.pressedZone = null;
        result.pressId = null;
        result.reason = '追蹤遺失，已取消按壓與長按計時';
        return result;
      }

      if (event.event === 'touch_up') {
        const longTriggered = checkLongPress();
        const finished = activePress;
        activePress = null;
        armed = true;
        result.pressedZone = null;
        result.pressId = null;
        if (longTriggered) {
          result.action = longTriggered.action;
          result.zone = finished.zone;
          result.reason = '長按達門檻，切下一首';
        } else if (finished.action === 'music_control' && !finished.longPressFired) {
          result.action = 'music_play_pause';
          result.zone = finished.zone;
          result.reason = '短按放開，切換播放／暫停';
        } else if (finished.action === 'music_control' && finished.longPressFired) {
          result.reason = '本次長按已切歌，放開不再切換';
        }
        return result;
      }

      if (event.event === 'hover') {
        if (!activePress) {
          armed = true;
        } else {
          const longTriggered = checkLongPress();
          if (longTriggered) {
            result.action = longTriggered.action;
            result.zone = longTriggered.zone;
            result.reason = '長按達門檻，立即切下一首';
          }
        }
        result.pressedZone = activePress?.zone ?? null;
        result.pressId = activePress?.pressId ?? null;
        return result;
      }

      // touch_down
      if (!armed) {
        result.reason = '尚未解除原按壓或尚未建立追蹤';
        return result;
      }

      lastPressId = event.press_id;
      const button = findButtonByZone(currentButtons, event.zone);
      if (!button) {
        activePress = {
          pressId: event.press_id, zone: event.zone, action: null,
          triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: false,
        };
        result.reason = '找不到對應 zone 設定';
      } else if (!button.enabled) {
        activePress = {
          pressId: event.press_id, zone: event.zone, action: null,
          triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: false,
        };
        result.reason = '按鈕停用';
      } else if (!ACTIONS.has(button.action)) {
        activePress = {
          pressId: event.press_id, zone: event.zone, action: null,
          triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: false,
        };
        result.reason = '不支援此動作';
      } else if (button.action === 'light_toggle') {
        activePress = {
          pressId: event.press_id, zone: event.zone, action: 'light_toggle',
          triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs: 0, longPressFired: true,
        };
        result.action = 'light_toggle';
        result.zone = event.zone;
      } else {
        const longPressMs = isPositiveInt(button.long_press_ms) ? button.long_press_ms : DEFAULT_LONG_PRESS_MS;
        activePress = {
          pressId: event.press_id, zone: event.zone, action: 'music_control',
          triggerSeq: event.seq, startedAt: monotonicNow(), longPressMs, longPressFired: false,
        };
        result.reason = `音樂鍵按住中（達 ${longPressMs} ms 切下一首，短按放開播／暫停）`;
      }

      result.pressedZone = activePress.zone;
      result.pressId = activePress.pressId;
      return result;
    },
  };
}

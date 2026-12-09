// 展示頁的按鍵功能判斷（純邏輯，不碰 DOM）。規則依 shared/PROTOCOL.md 觸控事件 v2 的按鈕設定：
// light_toggle：touch_down 送一次切換；music_control：按住達 longPressMs 立即下一首，
// 未達即放開於 touch_up 播放／暫停，已切歌的同一次按壓放開不再切換；tracking_lost 一律不動作。
// slide_next：展示用的自訂功能，touch_down 送一次「下一頁」，不連接任何設備。

export const DEFAULT_BUTTONS = Object.freeze([
  { zone: 'left', label: '燈', action: 'light_toggle' },
  { zone: 'right', label: '音樂', action: 'music_control', longPressMs: 3000 },
]);

export const ACTIONS = Object.freeze({
  light_toggle: '教室電燈 開／關',
  music_control: '音樂控制',
  slide_next: '簡報下一頁（示範）',
  none: '不指派',
});
const LONG_PRESS_MS = 3000;

// 由網頁選單的 { left, right } 產生按鈕設定；未知或 none 的功能不列入。
export function buttonsFromChoice(choice) {
  return ['left', 'right']
    .filter(zone => choice[zone] && choice[zone] !== 'none' && choice[zone] in ACTIONS)
    .map(zone => ({ zone, action: choice[zone], ...(choice[zone] === 'music_control' ? { longPressMs: LONG_PRESS_MS } : {}) }));
}

export function createController(buttons = DEFAULT_BUTTONS) {
  const byZone = new Map(buttons.map(button => [button.zone, button]));
  let session = null;
  let lastSeq = 0;
  let held = null; // { zone, pressId, startMs, fired }

  function reset() { held = null; }

  return {
    get held() { return held && { ...held }; },

    // 回傳本幀要執行的動作陣列：{ type: 'light_toggle' | 'play_pause' | 'next_track', zone }
    handle(frame, nowMs) {
      if (frame.session_id !== session) { session = frame.session_id; lastSeq = 0; reset(); }
      if (!(frame.seq > lastSeq)) return [];
      lastSeq = frame.seq;
      const actions = this.tick(nowMs);
      const button = byZone.get(frame.zone);
      if (frame.event === 'tracking_lost') { reset(); return actions; }
      if (frame.event === 'touch_down' && button) {
        held = { zone: frame.zone, pressId: frame.press_id, startMs: nowMs, fired: false };
        if (button.action === 'light_toggle' || button.action === 'slide_next') {
          held.fired = true;
          actions.push({ type: button.action, zone: frame.zone });
        }
        return actions;
      }
      if (frame.event === 'touch_up' && held && frame.press_id === held.pressId) {
        const done = held;
        reset();
        if (byZone.get(done.zone)?.action === 'music_control' && !done.fired) {
          actions.push({ type: 'play_pause', zone: done.zone });
        }
      }
      return actions;
    },

    // 主迴圈定時呼叫：按住音樂鍵達門檻時立即切歌，不等放開。
    tick(nowMs) {
      if (!held || held.fired) return [];
      const button = byZone.get(held.zone);
      if (button?.action === 'music_control' && nowMs - held.startMs >= button.longPressMs) {
        held.fired = true;
        return [{ type: 'next_track', zone: held.zone }];
      }
      return [];
    },

    // 0～1：音樂鍵長按進度，供畫面顯示；未按住時為 null。
    longPressProgress(nowMs) {
      const button = held && byZone.get(held.zone);
      if (!held || button?.action !== 'music_control') return null;
      return Math.min(1, (nowMs - held.startMs) / button.longPressMs);
    },
  };
}

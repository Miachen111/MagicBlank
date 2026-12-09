import assert from 'node:assert/strict';
import test from 'node:test';
import { createController } from './demo-logic.mjs';

function run(steps) {
  const controller = createController();
  let seq = 0;
  const actions = [];
  for (const [t, event, zone, pressId, session = 's1'] of steps) {
    if (event === 'tick') { actions.push(...controller.tick(t)); continue; }
    seq += 1;
    actions.push(...controller.handle({ session_id: session, seq, event, zone, press_id: pressId }, t));
  }
  return actions.map(a => a.type);
}

test('左鍵按下立即切換燈，放開不再動作', () => {
  assert.deepEqual(run([[0, 'touch_down', 'left', 1], [400, 'touch_up', 'left', 1]]), ['light_toggle']);
});

test('音樂短按：放開時播放／暫停，按下時不動作', () => {
  assert.deepEqual(run([[0, 'touch_down', 'right', 1], [1970, 'touch_up', 'right', 1]]), ['play_pause']);
});

test('音樂長按：滿 3 秒立即下一首，放開不再播放／暫停', () => {
  assert.deepEqual(run([[0, 'touch_down', 'right', 1], [2999, 'tick'], [3000, 'tick'], [3100, 'tick'],
    [4000, 'touch_up', 'right', 1]]), ['next_track']);
});

test('追蹤遺失取消按壓：不播放、不切歌', () => {
  assert.deepEqual(run([[0, 'touch_down', 'right', 1], [1000, 'tracking_lost', null, 1], [5000, 'tick']]), []);
});

test('新 session 清除舊按壓，舊的 touch_up 不動作', () => {
  assert.deepEqual(run([[0, 'touch_down', 'right', 1, 's1'], [500, 'touch_up', 'right', 1, 's2'], [5000, 'tick']]), []);
});

test('重複或倒退的 seq 不重複執行', () => {
  const controller = createController();
  const down = { session_id: 's1', seq: 5, event: 'touch_down', zone: 'left', press_id: 1 };
  assert.equal(controller.handle(down, 0).length, 1);
  assert.equal(controller.handle(down, 10).length, 0);
});

// Local simulation decisions only. No command publisher, GPIO or device execution.
import { createSimulation, validateSimulatedEvent } from '../simulation.mjs';

export function createMapping(buttons, { now = Date.now, maxAgeMs = 5000 } = {}) {
  const deviceId = 'desk-01';
  let online = false;
  let waitingForSession = false;
  let receiver = null;
  const status = (text, fill = 'grey') => ({ fill, shape: 'ring', text });
  const result = (reason, accepted = false, event = null, action = null) => ({
    action,
    diagnostic: { source: 'simulated', accepted, event: event?.event ?? null,
      seq: event?.seq ?? null, reason },
    status: status(reason, action ? 'green' : accepted ? 'blue' : 'grey'),
  });
  function clear() { waitingForSession = false; receiver = null; }
  return {
    connectionChanged(connection) {
      const connected = connection?.fill === 'green';
      if (connected !== online) clear();
      online = connected;
      return result(online ? 'MQTT 已連線；請點開始接收模擬' : 'MQTT 離線；已取消按壓');
    },
    reset() {
      clear();
      if (!online) return result('MQTT 尚未連線');
      waitingForSession = true;
      return result('等待新 session 的第一筆 hover');
    },
    receive(event, { topic, retain = false } = {}) {
      if (!online) return result('MQTT 離線');
      if (topic !== 'ghosttouch/test/desk-01/touch') return result('不是本機測試 topic');
      if (retain || !validateSimulatedEvent(event)) {
        clear();
        return result('retained 或無效資料；已取消按壓，請重新開始');
      }
      // Both endpoints are on this Windows host. Not a cross-machine clock guarantee.
      const age = now() - event.timestamp_ms;
      if (age < 0 || age > maxAgeMs) {
        clear();
        return result('本機事件時間無效或已逾 5 秒；請重新開始', false, event);
      }
      if (event.device_id !== deviceId) return result('不是目前桌面', false, event);
      if (!receiver) {
        if (!waitingForSession) return result('請先點開始接收模擬', false, event);
        if (event.event !== 'hover' || event.seq !== 1) return result('必須先收到 seq=1 的 hover', false, event);
        receiver = createSimulation(buttons, deviceId, event.session_id);
        waitingForSession = false;
      }
      const received = receiver.receive(event);
      const action = received.action ? {
        source: 'simulated', device_id: deviceId, session_id: event.session_id,
        seq: event.seq, button_id: received.pressedId, action: received.action,
        executed: false,
      } : null;
      return result(received.reason || (action ? '按鈕映射完成；尚未執行設備' : '只更新追蹤／釋放狀態'),
        received.accepted, event, action);
    },
  };
}

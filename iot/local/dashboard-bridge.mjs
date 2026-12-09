// Loopback-only bridge between browser WebSocket and local MQTT simulation pipeline.
import { validateSimulatedEvent } from '../simulation.mjs';
import { createMapping } from './mapping.mjs';
import { createCommandTracker } from './command-tracker.mjs';

const touchTopic = 'ghosttouch/test/desk-01/touch';
const stateTopic = 'ghosttouch/test/desk-01/state';

export function createDashboardBridge(buttons, options = {}) {
  const mapping = createMapping(buttons, options);
  const tracker = createCommandTracker(options);
  let lastVerdict = 'INFO';
  let lastMessage = 'INFO: 等待 MQTT 連線';
  let active = false;

  const statusPayload = (verdict = lastVerdict, message = lastMessage) => {
    const snap = tracker.snapshot();
    lastVerdict = verdict;
    lastMessage = message;
    return {
      type: 'status',
      source: 'simulated',
      mqttOnline: snap.online,
      led: snap.led,
      pendingId: snap.pendingId,
      verdict,
      message,
    };
  };

  const nodeStatus = (verdict, message) => ({
    fill: verdict === 'PASS' ? 'green' : verdict === 'FAIL' ? 'red' : verdict === 'WAIT' ? 'blue' : 'grey',
    shape: 'ring',
    text: message,
  });

  const output = ({ mqttTouch = null, mqttCommand = null, wsMessages = [], debug = null, verdict = lastVerdict, message = lastMessage } = {}) => ({
    mqttTouch,
    mqttCommand,
    wsMessages,
    debug,
    nodeStatus: nodeStatus(verdict, message),
  });

  function resetAll() {
    const mapRes = mapping.reset();
    const trackRes = tracker.reset();
    const status = statusPayload(trackRes.verdict, trackRes.message);
    return output({
      wsMessages: [{ ...status, mapReason: mapRes.diagnostic.reason }],
      debug: trackRes.message,
      verdict: trackRes.verdict,
      message: trackRes.message,
    });
  }

  return {
    snapshot: () => ({ ...tracker.snapshot(), active, verdict: lastVerdict, message: lastMessage }),

    connectionChanged(connection) {
      const connected = connection?.fill === 'green';
      const mapRes = mapping.connectionChanged(connection);
      const trackRes = tracker.connectionChanged(connected);
      const status = statusPayload(trackRes.verdict, trackRes.message);
      return output({
        wsMessages: [{ ...status, mapReason: mapRes.diagnostic.reason }],
        debug: trackRes.message,
        verdict: trackRes.verdict,
        message: trackRes.message,
      });
    },

    reset: resetAll,

    receiveClient(message) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        return output({
          wsMessages: [{ type: 'error', verdict: 'FAIL', message: 'FAIL: 無效的瀏覽器橋接訊息' }],
          verdict: 'FAIL',
          message: 'FAIL: 無效的瀏覽器橋接訊息',
        });
      }
      if (message.type === 'sync') {
        active = true;
        return output({ wsMessages: [statusPayload()] });
      }
      if (message.type === 'reset') {
        active = true;
        return resetAll();
      }
      if (message.type === 'touch') {
        if (!tracker.snapshot().online) {
          const msg = 'FAIL: MQTT 尚未連線，未轉發模擬觸控';
          return output({
            wsMessages: [statusPayload('FAIL', msg)],
            debug: msg,
            verdict: 'FAIL',
            message: msg,
          });
        }
        const event = message.event;
        if (!validateSimulatedEvent(event) || event.device_id !== 'desk-01') {
          const msg = 'FAIL: 瀏覽器觸控格式無效，未發布到 MQTT';
          return output({
            wsMessages: [{ type: 'error', verdict: 'FAIL', message: msg }],
            debug: msg,
            verdict: 'FAIL',
            message: msg,
          });
        }
        return output({ mqttTouch: event });
      }
      return output({
        wsMessages: [{ type: 'error', verdict: 'FAIL', message: 'FAIL: 不支援的橋接訊息類型' }],
        verdict: 'FAIL',
        message: 'FAIL: 不支援的橋接訊息類型',
      });
    },

    receiveTouch(event, metadata = {}) {
      const mapped = mapping.receive(event, { topic: metadata.topic ?? touchTopic, retain: metadata.retain === true });
      const wsMessages = [{
        type: 'touch',
        event: mapped.diagnostic.accepted ? event : null,
        diagnostic: mapped.diagnostic,
        action: mapped.action,
      }];
      if (!mapped.action) {
        return output({ wsMessages });
      }
      const submitted = tracker.submit(mapped.action);
      if (!submitted) return output({ wsMessages });
      const status = statusPayload(submitted.verdict, submitted.message);
      if (submitted.command) {
        wsMessages.push({
          type: 'command',
          command: submitted.command,
          verdict: submitted.verdict,
          message: submitted.message,
          snapshot: tracker.snapshot(),
        });
      } else {
        wsMessages.push(status);
      }
      return output({
        mqttCommand: submitted.command,
        wsMessages,
        debug: submitted.message,
        verdict: submitted.verdict,
        message: submitted.message,
      });
    },

    receiveState(state, metadata = {}) {
      if (metadata.topic && metadata.topic !== stateTopic) return null;
      const result = tracker.receive(state, { retain: metadata.retain === true });
      if (!result) return null;
      statusPayload(result.verdict, result.message);
      return output({
        wsMessages: [{
          type: 'state',
          state,
          verdict: result.verdict,
          message: result.message,
          snapshot: tracker.snapshot(),
        }],
        debug: result.message,
        verdict: result.verdict,
        message: result.message,
      });
    },

    sweep() {
      const expired = tracker.sweep();
      if (!expired) return null;
      statusPayload(expired.verdict, expired.message);
      return output({
        wsMessages: [{
          type: 'timeout',
          verdict: expired.verdict,
          message: expired.message,
          snapshot: tracker.snapshot(),
        }],
        debug: expired.message,
        verdict: expired.verdict,
        message: expired.message,
      });
    },
  };
}

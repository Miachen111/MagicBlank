import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { readLocalDeviceConfig } from './device-contract.mjs';
import { createMockLed } from './mock-led.mjs';

let client;
let closing = false;
async function shutdown(error) {
  if (closing) return;
  closing = true;
  if (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
  if (client) await client.endAsync(true);
}

try {
  const config = readLocalDeviceConfig();
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--follow-simulated-sessions') || args.length > 1) {
    throw new Error('可用參數只有 --follow-simulated-sessions（本機 Node-RED 串接專用）');
  }
  const followSimulatedSessions = args.includes('--follow-simulated-sessions');
  const device = createMockLed({ ...config, followSimulatedSessions });
  client = await mqtt.connectAsync(config.url, {
    clientId: `mb-mock-${randomUUID()}`, clean: true, reconnectPeriod: 0,
    connectTimeout: 3000, queueQoSZero: false, resubscribe: false,
  }, false);
  client.on('error', error => { void shutdown(error); });
  client.on('close', () => { if (!closing) void shutdown(new Error('Broker 連線中斷，請手動重新啟動模擬執行端')); });
  client.on('message', (topic, payload, packet) => {
    if (closing || topic !== config.commandTopic) return;
    let command;
    try { command = JSON.parse(payload.toString()); }
    catch { console.error('IGNORED: 無效 JSON'); return; }
    const received = device.receive(command, { retain: packet.retain === true });
    if (!received.state) { console.error(`IGNORED: ${received.ignored}`); return; }
    // In-memory changes are synchronous; sends are bounded by the active connection.
    client.publish(config.stateTopic, JSON.stringify(received.state), { qos: 1, retain: false }, error => {
      if (error) { void shutdown(error); return; }
      const state = received.state;
      console.log(`${received.duplicate ? 'CACHED' : state.result.toUpperCase()}: ${state.command_id} LED=${state.reported_state.led}${state.error ? ` error=${state.error}` : ''}${['COMMAND_EXPIRED', 'COMMAND_TIME_INVALID'].includes(state.error) ? ` age_ms=${Date.now() - command.timestamp_ms}` : ''} (simulation)`);
    });
  });
  const grants = await client.subscribeAsync(config.commandTopic, { qos: 1 });
  if (!grants.length || grants.some(grant => grant.qos !== 1)) throw new Error('Broker 未接受 QoS 1 訂閱');
  console.log(`READY: mock LED executor; session=${followSimulatedSessions ? 'follow-simulated-sessions (local prototype)' : config.sessionId}`);
  console.log(`COMMAND: ${config.commandTopic}`);
  console.log(`STATE: ${config.stateTopic}`);
  console.log('Simulation only. Initial LED=false. No GPIO or hardware access. Ctrl+C to stop.');
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
} catch (error) {
  await shutdown(error);
}

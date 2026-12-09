// v1 Pi 5 (desk-01) LED executor daemon.
// Supports loopback local practice and authenticated cross-machine MQTT via env vars.
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { readMqttConfig } from './mqtt-config.mjs';
import { createHardwareLedDriver, createSimulationLedDriver, createV1Executor } from './v1-executor.mjs';

let client;
let closing = false;

async function shutdown(error) {
  if (closing) return;
  closing = true;
  if (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
  if (client) await client.endAsync(true);
}

try {
  const mqttConfig = readMqttConfig(process.env, { defaultDeviceId: 'desk-01' });
  const allowSimulated = process.env.GHOSTTOUCH_ALLOW_SIMULATED === 'true';
  const driverKind = (process.env.GHOSTTOUCH_LED_DRIVER ?? 'simulation').trim();

  const driver = driverKind === 'simulation'
    ? createSimulationLedDriver()
    : driverKind === 'gpio'
      ? createHardwareLedDriver({
          chip: process.env.GHOSTTOUCH_GPIO_CHIP,
          pin: process.env.GHOSTTOUCH_LED_GPIO_PIN,
          activeHigh: process.env.GHOSTTOUCH_LED_ACTIVE_HIGH !== 'false',
          apiVersion: process.env.GHOSTTOUCH_GPIOD_API ?? 'v2',
        })
      : (() => { throw new Error('GHOSTTOUCH_LED_DRIVER 僅支援 simulation 或 gpio'); })();

  const executor = createV1Executor({ deviceId: mqttConfig.deviceId, allowSimulated, driver });
  const commandTopic = `ghosttouch/v1/${mqttConfig.deviceId}/command`;
  const stateTopic = `ghosttouch/v1/${mqttConfig.deviceId}/state`;

  client = await mqtt.connectAsync(mqttConfig.url, {
    clientId: `mb-v1-exec-${randomUUID()}`,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 3000,
    queueQoSZero: false,
    resubscribe: false,
    ...mqttConfig.connectOptions,
  }, false);

  client.on('error', err => { void shutdown(err); });
  client.on('close', () => { if (!closing) void shutdown(new Error('Broker 連線中斷，請重新啟動 v1 執行端')); });
  client.on('message', (topic, payload, packet) => {
    if (closing || topic !== commandTopic) return;
    let command;
    try { command = JSON.parse(payload.toString()); }
    catch { console.error('IGNORED: 無效 JSON'); return; }
    const received = executor.receive(command, { retain: packet.retain === true });
    if (!received.state) { console.error(`IGNORED: ${received.ignored}`); return; }
    client.publish(stateTopic, JSON.stringify(received.state), { qos: 1, retain: false }, err => {
      if (err) { void shutdown(err); return; }
      const s = received.state;
      console.log(`${received.duplicate ? 'CACHED' : s.result.toUpperCase()}: ${s.command_id} source=${s.source} LED=${s.reported_state.led}${s.error ? ` error=${s.error}` : ''} (${s.observation})`);
    });
  });

  const grants = await client.subscribeAsync(commandTopic, { qos: 1 });
  if (!grants.length || grants.some(g => g.qos !== 1)) throw new Error('Broker 未接受 QoS 1 訂閱');

  console.log(`READY: v1 LED executor (${mqttConfig.deviceId}); driver=${driver.observation}; allowSimulated=${allowSimulated}; broker=${mqttConfig.host}:${mqttConfig.port}`);
  console.log(`COMMAND: ${commandTopic}`);
  console.log(`STATE: ${stateTopic}`);
  console.log('Ctrl+C to stop.');
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
} catch (error) {
  await shutdown(error);
}

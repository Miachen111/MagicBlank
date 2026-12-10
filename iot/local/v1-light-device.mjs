// v1 Pi 4 (light-01) MG996R light-switch executor daemon (simulation by default; hardware via iot/servo_press.py).
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { readMqttConfig } from './mqtt-config.mjs';
import { createHardwareServoDriver, createSimulationServoDriver, createV1LightExecutor } from './v1-light-executor.mjs';

let client;
let closing = false;

async function shutdown(error) {
  if (closing) return;
  closing = true;
  if (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
  if (client) await client.endAsync(true);
}

try {
  const mqttConfig = readMqttConfig(process.env, { defaultDeviceId: process.env.GHOSTTOUCH_LIGHT_DEVICE_ID ?? 'light-01' });
  const allowSimulated = process.env.GHOSTTOUCH_ALLOW_SIMULATED === 'true';
  const driverKind = (process.env.GHOSTTOUCH_SERVO_DRIVER ?? 'simulation').trim();

  const driver = driverKind === 'simulation'
    ? createSimulationServoDriver()
    : driverKind === 'hardware'
      ? createHardwareServoDriver({
          pin: process.env.GHOSTTOUCH_SERVO_GPIO_PIN ?? 13,
          restUs: process.env.GHOSTTOUCH_SERVO_REST_US,
          pressUs: process.env.GHOSTTOUCH_SERVO_PRESS_US,
          holdMs: process.env.GHOSTTOUCH_SERVO_HOLD_MS ?? 400,
          settleMs: process.env.GHOSTTOUCH_SERVO_SETTLE_MS ?? 1000,
          powerVerified: process.env.GHOSTTOUCH_SERVO_POWER_VERIFIED,
          python: process.env.GHOSTTOUCH_SERVO_PYTHON,
        })
      : (() => { throw new Error('GHOSTTOUCH_SERVO_DRIVER 僅支援 simulation 或 hardware'); })();

  const executor = createV1LightExecutor({ deviceId: mqttConfig.deviceId, allowSimulated, driver });
  const commandTopic = `ghosttouch/v1/${mqttConfig.deviceId}/command`;
  const stateTopic = `ghosttouch/v1/${mqttConfig.deviceId}/state`;

  client = await mqtt.connectAsync(mqttConfig.url, {
    clientId: `mb-v1-light-${randomUUID()}`,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 3000,
    queueQoSZero: false,
    resubscribe: false,
    ...mqttConfig.connectOptions,
  }, false);

  client.on('error', err => { void shutdown(err); });
  client.on('close', () => { if (!closing) void shutdown(new Error('Broker 連線中斷，請重新啟動 light-01 執行端')); });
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
      console.log(`${received.duplicate ? 'CACHED' : s.result.toUpperCase()}: ${s.command_id} source=${s.source} action=${s.reported_state.action}${s.error ? ` error=${s.error}` : ''} (${s.observation})`);
    });
  });

  const grants = await client.subscribeAsync(commandTopic, { qos: 1 });
  if (!grants.length || grants.some(g => g.qos !== 1)) throw new Error('Broker 未接受 QoS 1 訂閱');

  console.log(`READY: v1 light-01 Servo executor (${mqttConfig.deviceId}); driver=${driver.observation}; allowSimulated=${allowSimulated}; broker=${mqttConfig.host}:${mqttConfig.port}`);
  console.log(`COMMAND: ${commandTopic}`);
  console.log(`STATE: ${stateTopic}`);
  if (driver.config) console.log(`SERVO: GPIO${driver.config.pin} ${driver.config.restUs}→${driver.config.pressUs}→${driver.config.restUs} µs, hold ${driver.config.holdMs} ms, settle ${driver.config.settleMs} ms`);
  console.log('Ctrl+C to stop.');
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
} catch (error) {
  await shutdown(error);
}

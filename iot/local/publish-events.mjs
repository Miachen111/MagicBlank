// Observation-only publisher: fixed test topic, loopback broker, no device commands.
import mqtt from 'mqtt';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateSimulatedEvent } from '../simulation.mjs';

const host = process.env.MQTT_HOST ?? '127.0.0.1';
const port = Number(process.env.MQTT_PORT ?? 1883);
const topic = 'ghosttouch/test/desk-01/touch';
let client;
let timeout;

async function publishEvents() {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)
      || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('此觀察練習只接受 loopback MQTT_HOST 與有效 MQTT_PORT');
  }
  const fixtures = JSON.parse(await readFile(new URL('../../shared/events.example.json', import.meta.url), 'utf8'));
  if (!Array.isArray(fixtures) || fixtures.length !== 4 || !fixtures.every(validateSimulatedEvent)) {
    throw new Error('共用模擬範例不符合目前格式');
  }
  const args = process.argv.slice(2);
  let buttonId = null;
  let duplicateDown = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--button' && args[index + 1]) buttonId = args[++index];
    else if (args[index] === '--duplicate-down') duplicateDown = true;
    else throw new Error('參數：--button led_on|led_off|servo_preset；--duplicate-down');
  }
  let point = null;
  if (buttonId) {
    const config = JSON.parse(await readFile(new URL('../../shared/buttons.json', import.meta.url), 'utf8'));
    const button = config.buttons.find(button => button.id === buttonId);
    if (!button) throw new Error('找不到指定的共用按鈕');
    point = { x: (button.x_min + button.x_max) / 2, y: (button.y_min + button.y_max) / 2 };
  }
  const sessionId = randomUUID();
  const address = `mqtt://${host === '::1' ? '[::1]' : host}:${port}`;
  client = await mqtt.connectAsync(address, {
    clientId: `mb-observe-${randomUUID()}`, clean: true,
    reconnectPeriod: 0, connectTimeout: 3000, queueQoSZero: false,
  }, false);
  console.log(`Topic: ${topic}`);
  console.log(`Broker: ${address}; session=${sessionId}`);
  let sent = 0;
  for (const [index, fixture] of fixtures.entries()) {
    const event = { ...fixture, ...(point && fixture.event !== 'tracking_lost' ? point : {}),
      session_id: sessionId, seq: index + 1, timestamp_ms: Date.now() };
    await client.publishAsync(topic, JSON.stringify(event), { qos: 1, retain: false });
    sent++;
    console.log(`SENT #${event.seq} ${event.event} source=${event.source}`);
    if (duplicateDown && event.event === 'touch_down') {
      await client.publishAsync(topic, JSON.stringify(event), { qos: 1, retain: false });
      sent++;
      console.log(`SENT #${event.seq} touch_down DUPLICATE (same session/seq/payload)`);
    }
    if (index < fixtures.length - 1) await delay(600);
  }
  console.log(`SENT: ${sent} simulated events acknowledged by Broker. Check Node-RED Debug for receipt.`);
  console.log('No device commands or hardware actions. Example distances are simulated.');
}

try {
  await Promise.race([
    publishEvents(),
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('10 秒內未完成發送')), 10000);
    }),
  ]);
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  if (client) await client.endAsync(true);
}

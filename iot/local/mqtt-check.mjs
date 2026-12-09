// Two independent clients prove broker-mediated delivery. No touch/command topics.
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';

const host = process.env.MQTT_HOST ?? '127.0.0.1';
const port = Number(process.env.MQTT_PORT ?? 1883);
if (!['127.0.0.1', 'localhost', '::1'].includes(host)
    || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('FAIL: 此練習只接受 loopback MQTT_HOST 與有效 MQTT_PORT。');
  process.exitCode = 1;
} else {
  const address = `mqtt://${host === '::1' ? '[::1]' : host}:${port}`;
  const topic = `ghosttouch/test/${randomUUID()}/ping`;
  const payload = JSON.stringify({ source: 'simulated', message: 'MagicBlank local MQTT check' });
  const options = { clean: true, reconnectPeriod: 0, connectTimeout: 3000, queueQoSZero: false };
  const clients = [];
  let done = false;
  let ready = 0;
  const finish = error => {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    for (const client of clients) client.end(true);
    if (error) {
      console.error(`FAIL: ${error.message}`);
      console.error('請先啟動本機 Mosquitto；此測試不會自動重連或啟動 Broker。');
      process.exitCode = 1;
    } else {
      console.log('PASS: 2 MQTT clients connected; QoS 1 non-retained publish/subscribe received.');
      console.log('Simulated transport check only; no touch, command, GPIO or hardware actions.');
    }
  };
  const timeout = setTimeout(() => finish(new Error('8 秒內未完成收發')), 8000);
  const subscriber = mqtt.connect(address, { ...options, clientId: `mb-sub-${randomUUID()}` });
  const publisher = mqtt.connect(address, { ...options, clientId: `mb-pub-${randomUUID()}` });
  clients.push(subscriber, publisher);
  for (const client of clients) {
    client.on('error', finish);
    client.on('close', () => { if (!done) finish(new Error('測試完成前連線中斷')); });
    client.on('connect', () => {
      if (++ready !== 2 || done) return;
      subscriber.subscribe(topic, { qos: 1 }, (error, grants) => {
        if (error || !grants?.length || grants.some(grant => grant.qos !== 1)) {
          finish(error ?? new Error('Broker 未接受 QoS 1 訂閱')); return;
        }
        publisher.publish(topic, payload, { qos: 1, retain: false }, error => { if (error) finish(error); });
      });
    });
  }
  subscriber.on('message', (receivedTopic, message, packet) => {
    if (receivedTopic !== topic || done) return;
    if (message.toString() !== payload || packet.retain || packet.qos !== 1) {
      finish(new Error('收到的內容、QoS 或 retain 與預期不符')); return;
    }
    finish();
  });
}

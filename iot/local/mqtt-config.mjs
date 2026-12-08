// Shared MQTT connection configuration with cross-machine auth guard.
// Loopback (127.0.0.1 / localhost / ::1) allows anonymous local practice;
// any non-loopback MQTT_HOST requires explicit MQTT_USERNAME and MQTT_PASSWORD.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const HOST_PATTERN = /^[A-Za-z0-9.:_-]{1,253}$/;

export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(host);
}

export function readMqttConfig(env = process.env, { defaultDeviceId = 'desk-01' } = {}) {
  const host = (env.MQTT_HOST ?? '127.0.0.1').trim();
  const port = Number(env.MQTT_PORT ?? 1883);
  const deviceId = (env.GHOSTTOUCH_DEVICE_ID ?? defaultDeviceId).trim();
  const username = (env.MQTT_USERNAME ?? '').trim();
  const password = env.MQTT_PASSWORD ?? '';

  if (!HOST_PATTERN.test(host)) throw new Error('無效 MQTT_HOST');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('無效 MQTT_PORT');
  if (!DEVICE_ID_PATTERN.test(deviceId)) throw new Error('device_id 只能包含英數、底線或連字號');

  const loopback = isLoopbackHost(host);
  if (!loopback && (!username || !password)) {
    throw new Error('連線非本機 MQTT_HOST 時，必須提供 MQTT_USERNAME 與 MQTT_PASSWORD（禁止跨機匿名連線）');
  }
  if ((username && !password) || (!username && password)) {
    throw new Error('MQTT_USERNAME 與 MQTT_PASSWORD 必須成對提供');
  }

  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const connectOptions = username ? { username, password } : {};

  return {
    host,
    port,
    loopback,
    deviceId,
    url: `mqtt://${formattedHost}:${port}`,
    connectOptions,
  };
}

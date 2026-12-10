// v1 Pi 4 (music-01) audio player daemon (simulation by default; real playback via mpv IPC).
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { readMqttConfig } from './mqtt-config.mjs';
import {
  DEFAULT_AUDIO_DEVICE,
  createMpvMusicDriver,
  createSimulationMusicDriver,
  createV1MusicExecutor,
} from './v1-music-executor.mjs';

let client;
let driver;
let closing = false;
let queue = Promise.resolve();

async function shutdown(error) {
  if (closing) return;
  closing = true;
  if (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
  if (client) await client.endAsync(true).catch(() => {});
  if (driver) await driver.stop().catch(() => {});
}

try {
  const mqttConfig = readMqttConfig(process.env, { defaultDeviceId: process.env.GHOSTTOUCH_MUSIC_DEVICE_ID ?? 'music-01' });
  const allowSimulated = process.env.GHOSTTOUCH_ALLOW_SIMULATED === 'true';
  const driverKind = (process.env.GHOSTTOUCH_MUSIC_DRIVER ?? 'simulation').trim();

  driver = driverKind === 'simulation'
    ? createSimulationMusicDriver()
    : driverKind === 'mpv'
      ? createMpvMusicDriver({
          musicDir: process.env.GHOSTTOUCH_MUSIC_DIR ?? 'data/music',
          audioDevice: process.env.GHOSTTOUCH_AUDIO_DEVICE ?? DEFAULT_AUDIO_DEVICE,
          volume: process.env.GHOSTTOUCH_MUSIC_VOLUME,
          mpvBin: process.env.GHOSTTOUCH_MPV_BIN ?? 'mpv',
        })
      : (() => { throw new Error('GHOSTTOUCH_MUSIC_DRIVER 僅支援 simulation 或 mpv'); })();

  await driver.start();
  const executor = createV1MusicExecutor({ deviceId: mqttConfig.deviceId, allowSimulated, driver });
  const commandTopic = `ghosttouch/v1/${mqttConfig.deviceId}/command`;
  const stateTopic = `ghosttouch/v1/${mqttConfig.deviceId}/state`;

  client = await mqtt.connectAsync(mqttConfig.url, {
    clientId: `mb-v1-music-${randomUUID()}`,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 3000,
    queueQoSZero: false,
    resubscribe: false,
    ...mqttConfig.connectOptions,
  }, false);

  client.on('error', err => { void shutdown(err); });
  client.on('close', () => { if (!closing) void shutdown(new Error('Broker 連線中斷，請重新啟動 music-01 執行端')); });
  client.on('message', (topic, payload, packet) => {
    if (closing || topic !== commandTopic) return;
    queue = queue.then(async () => {
      if (closing) return;
      let command;
      try { command = JSON.parse(payload.toString()); }
      catch { console.error('IGNORED: 無效 JSON'); return; }
      const received = await executor.receive(command, { retain: packet.retain === true });
      if (!received.state) { console.error(`IGNORED: ${received.ignored}`); return; }
      await client.publishAsync(stateTopic, JSON.stringify(received.state), { qos: 1, retain: false });
      const s = received.state;
      const playText = s.reported_state.playing === true ? 'playing' : s.reported_state.playing === false ? 'paused' : 'unknown';
      console.log(`${received.duplicate ? 'CACHED' : s.result.toUpperCase()}: ${s.command_id} source=${s.source} action=${s.reported_state.action} state=${playText} track=${s.reported_state.track ?? '-'}${s.error ? ` error=${s.error}` : ''} (${s.observation})`);
    }).catch(err => { void shutdown(err); });
  });

  const grants = await client.subscribeAsync(commandTopic, { qos: 1 });
  if (!grants.length || grants.some(g => g.qos !== 1)) throw new Error('Broker 未接受 QoS 1 訂閱');

  console.log(`READY: v1 music-01 audio executor (${mqttConfig.deviceId}); driver=${driver.observation}; allowSimulated=${allowSimulated}; broker=${mqttConfig.host}:${mqttConfig.port}`);
  console.log(`COMMAND: ${commandTopic}`);
  console.log(`STATE: ${stateTopic}`);
  console.log(`TRACKS (${driver.tracks.length}): ${driver.tracks.join(', ')}`);
  if (driver.config) {
    console.log(`AUDIO: dir=${driver.config.musicDir} device=${driver.config.audioDevice} volume=${driver.config.volume}`);
  }
  console.log('Ctrl+C to stop.');
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
} catch (error) {
  await shutdown(error);
}

// Dedicated loopback-only practice runtime. Nothing is imported into an existing runtime.
const port = Number(process.env.NODE_RED_PORT ?? 1880);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('NODE_RED_PORT 必須是 1024 到 65535 的整數');
}

module.exports = {
  uiHost: '127.0.0.1',
  uiPort: port,
  flowFile: 'flows.json',
  contextStorage: { default: { module: 'memory' } },
  functionExternalModules: false,
  webSocketNodeVerifyClient: ({ origin }) => !origin || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin),
  functionGlobalContext: {
    magicblankMapping: Promise.all([
      import('../simulation.mjs'),
      import('./mapping.mjs'),
      require('node:fs/promises').readFile(require('node:path').resolve(__dirname, '../../shared/buttons.json'), 'utf8'),
      import('./command-tracker.mjs'),
      import('./dashboard-bridge.mjs'),
      import('./v1-session.mjs'),
    ]).then(([simulation, mapping, contents, tracker, bridge, v1]) => {
      const config = JSON.parse(contents);
      simulation.assertButtonsConfig(config);
      const deviceId = process.env.GHOSTTOUCH_DEVICE_ID ?? 'desk-01';
      const lightDeviceId = process.env.GHOSTTOUCH_LIGHT_DEVICE_ID ?? 'light-01';
      const musicDeviceId = process.env.GHOSTTOUCH_MUSIC_DEVICE_ID ?? 'music-01';
      const allowSimulated = process.env.GHOSTTOUCH_ALLOW_SIMULATED === 'true';
      // 按下指示燈（desk-01 LED 按壓期間亮）預設開啟；設 GHOSTTOUCH_PRESS_LED=false 關閉。
      const pressIndicator = process.env.GHOSTTOUCH_PRESS_LED !== 'false';
      return {
        buttons: config.buttons,
        create: () => mapping.createMapping(config.buttons),
        createTracker: () => tracker.createCommandTracker(),
        createDashboardBridge: () => bridge.createDashboardBridge(config.buttons),
        createV1Receiver: () => v1.createV1Receiver(config.buttons, { deviceId, lightDeviceId, musicDeviceId, allowSimulated, pressIndicator }),
      };
    }),
  },
  editorTheme: { projects: { enabled: false } },
  logging: { console: { level: 'info', metrics: false, audit: false } },
};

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
  functionGlobalContext: {
    magicblankMapping: Promise.all([
      import('./mapping.mjs'),
      require('node:fs/promises').readFile(require('node:path').resolve(__dirname, '../../shared/buttons.json'), 'utf8'),
      import('./command-tracker.mjs'),
    ]).then(([mapping, contents, tracker]) => {
      const config = JSON.parse(contents);
      if (config.schema_version !== 1 || !Array.isArray(config.buttons)) throw new Error('按鈕設定格式無效');
      return { create: () => mapping.createMapping(config.buttons), createTracker: () => tracker.createCommandTracker() };
    }),
  },
  editorTheme: { projects: { enabled: false } },
  logging: { console: { level: 'info', metrics: false, audit: false } },
};

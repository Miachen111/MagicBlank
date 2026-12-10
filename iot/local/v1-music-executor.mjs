// v1 Pi 4 (music-01) audio player executor.
// Supports software simulation (default) and real playback via mpv JSON IPC (--audio-device=alsa/plughw:CARD=Headphones).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertV1Command } from './v1-session.mjs';

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac']);
export const DEFAULT_AUDIO_DEVICE = 'alsa/plughw:CARD=Headphones';
export const DEFAULT_SIM_TRACKS = Object.freeze(['sim-track-01.mp3', 'sim-track-02.mp3', 'sim-track-03.mp3']);

export function listAudioTracks(musicDir) {
  const absDir = resolve(musicDir);
  if (!existsSync(absDir)) {
    throw new Error(`找不到音樂資料夾：${absDir}；請先建立資料夾並放入 .mp3 檔案`);
  }
  const entries = readdirSync(absDir, { withFileTypes: true });
  const names = entries
    .filter(entry => entry.isFile() && !entry.name.startsWith('.') && AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase()))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (names.length === 0) {
    throw new Error(`音樂資料夾 ${absDir} 內沒有可播放的音訊檔（支援 .mp3/.wav/.ogg/.m4a/.flac）`);
  }
  return names.map(name => ({ name, path: join(absDir, name) }));
}

export function validateMusicVolume(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 80;
  const vol = Number(raw);
  if (!Number.isFinite(vol) || vol < 0 || vol > 100) {
    throw new Error('GHOSTTOUCH_MUSIC_VOLUME 必須為 0～100 的數字');
  }
  return Math.round(vol);
}

export function buildMpvArgs({ tracks, socketPath, audioDevice = DEFAULT_AUDIO_DEVICE, volume = 80 }) {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    throw new Error('播放清單不可為空');
  }
  const args = [
    '--no-video',
    '--no-terminal',
    '--idle=yes',
    '--pause',
    '--loop-playlist=inf',
    `--input-ipc-server=${socketPath}`,
  ];
  const dev = typeof audioDevice === 'string' ? audioDevice.trim() : '';
  if (dev && dev !== 'auto') args.push(`--audio-device=${dev}`);
  if (volume !== null && volume !== undefined) args.push(`--volume=${volume}`);
  args.push(...tracks.map(track => track.path));
  return args;
}

export function sendMpvIpc(socketPath, command, { timeoutMs = 2500, connect = net.createConnection } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const reqId = Math.floor(Math.random() * 1e9) + 1;
    let settled = false;
    let buffer = '';
    const socket = connect(socketPath);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) rejectPromise(err);
      else resolvePromise(value);
    };

    const timer = setTimeout(() => finish(new Error(`mpv IPC 逾時 (${timeoutMs} ms)`)), timeoutMs);

    socket.on('error', err => finish(err));
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ command, request_id: reqId })}\n`);
    });
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); }
        catch { continue; }
        if (msg.request_id !== reqId) continue;
        if (msg.error !== 'success') {
          finish(new Error(`mpv 回傳錯誤：${msg.error ?? 'unknown'}`));
        } else {
          finish(null, msg.data);
        }
        return;
      }
    });
    socket.on('close', () => {
      if (!settled) finish(new Error('mpv IPC 連線提前關閉'));
    });
  });
}

export function createSimulationMusicDriver({ tracks = DEFAULT_SIM_TRACKS } = {}) {
  const list = tracks.map(item => (typeof item === 'string' ? item : item.name));
  let index = 0;
  let playing = false;
  let lastAction = null;
  return {
    observation: 'simulation',
    tracks: list,
    getState: () => ({ action: lastAction, playing, track: list[index] ?? null }),
    async start() {},
    async stop() { playing = false; },
    async execute(action) {
      if (list.length === 0) throw new Error('NO_AUDIO_FILES');
      if (action === 'play_pause') {
        playing = !playing;
      } else if (action === 'next_track') {
        index = (index + 1) % list.length;
        playing = true;
      } else {
        throw new Error(`不支援的音樂動作：${action}`);
      }
      lastAction = action;
      return { action, playing, track: list[index] ?? null, observation: 'simulation' };
    },
  };
}

export function createMpvMusicDriver(config = {}, {
  spawnProcess = spawn,
  ipc = sendMpvIpc,
  sleep = delay,
} = {}) {
  const musicDir = config.musicDir ?? 'data/music';
  const audioDevice = config.audioDevice ?? DEFAULT_AUDIO_DEVICE;
  const volume = validateMusicVolume(config.volume);
  const mpvBin = (config.mpvBin ?? 'mpv').trim() || 'mpv';
  const tracks = config.tracks ?? listAudioTracks(musicDir);
  const socketPath = config.socketPath ?? join(tmpdir(), `magicblank-mpv-${process.pid}-${randomUUID().slice(0, 8)}.sock`);
  const args = buildMpvArgs({ tracks, socketPath, audioDevice, volume });

  let proc = null;
  let exited = false;
  let exitReason = null;
  let stderrTail = '';
  let state = { action: null, playing: false, track: tracks[0]?.name ?? null };

  return {
    observation: 'audio_commanded',
    config: { musicDir: resolve(musicDir), audioDevice, volume, mpvBin, socketPath, trackCount: tracks.length },
    tracks: tracks.map(t => t.name),
    getState: () => ({ ...state }),

    async start() {
      rmSync(socketPath, { force: true });
      exited = false;
      exitReason = null;
      stderrTail = '';
      proc = spawnProcess(mpvBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let spawnError = null;
      proc.on('error', err => {
        spawnError = err;
        exited = true;
        exitReason = err.code === 'ENOENT'
          ? `找不到 ${mpvBin}，請先在 Pi 4 執行：sudo apt update && sudo apt install -y mpv`
          : `無法啟動 ${mpvBin}：${err.message}`;
      });
      proc.stderr?.on('data', chunk => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });
      proc.on('exit', (code, signal) => {
        exited = true;
        if (!exitReason) {
          const detail = stderrTail.trim().split('\n').pop() ?? '';
          exitReason = `mpv 已結束 (code=${code}, signal=${signal})${detail ? `：${detail}` : ''}`;
        }
      });

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (spawnError || exited) throw new Error(exitReason ?? 'mpv 啟動失敗');
        try {
          const paused = await ipc(socketPath, ['get_property', 'pause'], { timeoutMs: 400 });
          const filename = await ipc(socketPath, ['get_property', 'filename'], { timeoutMs: 400 }).catch(() => tracks[0]?.name ?? null);
          state = { action: null, playing: paused === false, track: typeof filename === 'string' && filename ? filename : tracks[0]?.name ?? null };
          return;
        } catch {
          await sleep(60);
        }
      }
      await this.stop();
      throw new Error(`mpv IPC (${socketPath}) 5 秒內未就緒${stderrTail ? `：${stderrTail.trim()}` : ''}`);
    },

    async execute(action) {
      if (!proc || exited) {
        throw new Error(exitReason ?? 'mpv 尚未啟動或已結束');
      }
      if (action === 'play_pause') {
        await ipc(socketPath, ['cycle', 'pause']);
      } else if (action === 'next_track') {
        await ipc(socketPath, ['playlist-next', 'force']);
        await ipc(socketPath, ['set_property', 'pause', false]);
      } else {
        throw new Error(`不支援的音樂動作：${action}`);
      }
      const paused = await ipc(socketPath, ['get_property', 'pause']);
      const filename = await ipc(socketPath, ['get_property', 'filename']).catch(() => state.track);
      state = {
        action,
        playing: paused === false,
        track: typeof filename === 'string' && filename ? filename : state.track,
      };
      return { ...state, observation: 'audio_commanded' };
    },

    async stop() {
      if (proc && !exited) {
        await ipc(socketPath, ['quit'], { timeoutMs: 500 }).catch(() => {});
        try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      }
      proc = null;
      rmSync(socketPath, { force: true });
    },
  };
}

export function createV1MusicExecutor({
  deviceId = 'music-01',
  allowSimulated = false,
  driver = createSimulationMusicDriver(),
  maxCommands = 256,
  now = Date.now,
} = {}) {
  if (!Number.isInteger(maxCommands) || maxCommands < 1) throw new Error('maxCommands 必須為正整數');
  let executions = 0;
  let activeSession = null;
  const retiredSessions = new Set();
  const cache = new Map();
  const triggerIds = new Map();
  const clone = value => structuredClone(value);

  function report(command, result, error = null, musicState = driver.getState()) {
    return {
      schema_version: 1,
      command_id: command.command_id,
      device_id: command.device_id,
      session_id: command.session_id,
      source: command.source,
      result,
      reported_state: {
        action: musicState?.action ?? null,
        playing: typeof musicState?.playing === 'boolean' ? musicState.playing : null,
        track: typeof musicState?.track === 'string' ? musicState.track : null,
      },
      observation: driver.observation,
      error,
      timestamp_ms: now(),
    };
  }

  return {
    snapshot: () => ({
      ...driver.getState(),
      observation: driver.observation,
      executions,
      activeSession,
      cachedCommands: cache.size,
      allowSimulated,
    }),

    async receive(command, { retain = false } = {}) {
      if (retain) return { state: null, ignored: '拒絕 retained 音樂命令' };
      try {
        assertV1Command(command, { allowSimulated });
        if (command.device !== 'music') throw new Error('music-01 執行端只接受 device=music');
      } catch (err) {
        if (err.code === 'SIMULATED_NOT_ALLOWED' && command && typeof command === 'object'
            && typeof command.command_id === 'string' && command.device_id === deviceId
            && typeof command.session_id === 'string') {
          return { state: report(command, 'rejected', 'SIMULATED_NOT_ALLOWED', { action: null, playing: null, track: null }), executed: false };
        }
        return { state: null, ignored: err.message };
      }
      if (command.device_id !== deviceId) return { state: null, ignored: '不是目前音樂播放端' };
      if (retiredSessions.has(command.session_id)) {
        return { state: report(command, 'rejected', 'SESSION_RETIRED', { action: null, playing: null, track: null }), executed: false };
      }
      const fingerprint = JSON.stringify(Object.keys(command).sort().map(key => [key, command[key]]));
      const existing = cache.get(command.command_id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          return { state: report(command, 'rejected', 'COMMAND_ID_CONFLICT', { action: null, playing: null, track: null }), executed: false };
        }
        return { state: clone(existing.state), duplicate: true, executed: false };
      }
      const trigger = JSON.stringify([command.device_id, command.session_id, command.trigger_seq]);
      if (triggerIds.has(trigger)) {
        return { state: report(command, 'rejected', 'TRIGGER_ALREADY_USED', { action: null, playing: null, track: null }), executed: false };
      }
      if (cache.size >= maxCommands) {
        return { state: report(command, 'rejected', 'CACHE_FULL', { action: null, playing: null, track: null }), executed: false };
      }
      if (command.session_id !== activeSession) {
        if (activeSession !== null) retiredSessions.add(activeSession);
        activeSession = command.session_id;
      }
      try {
        const applied = await driver.execute(command.action);
        executions++;
        const state = report(command, 'applied', null, applied);
        cache.set(command.command_id, { fingerprint, state: clone(state) });
        triggerIds.set(trigger, command.command_id);
        return { state, duplicate: false, executed: true };
      } catch (err) {
        const code = err.message === 'NO_AUDIO_FILES' ? 'NO_AUDIO_FILES' : 'PLAYER_FAILURE';
        const state = report(command, 'failed', code, { action: null, playing: null, track: null });
        cache.set(command.command_id, { fingerprint, state: clone(state) });
        triggerIds.set(trigger, command.command_id);
        return { state, duplicate: false, executed: false, error: err.message };
      }
    },
  };
}

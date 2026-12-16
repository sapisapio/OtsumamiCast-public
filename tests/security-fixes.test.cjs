const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { atomicWriteJson, afterPrevious } = require('../server/json-store');

const tempDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ots-${name}-`));

test('a failed save does not stop later saves of the same file', async () => {
  const ProfileConfig = require('../server/profile-config');
  const dir = tempDir('profile');
  const target = path.join(dir, 'profile-config.json');
  // 保存先にフォルダーがあると置き換えに失敗する（ウイルス対策ソフトがつかんだときの代わり）
  fs.mkdirSync(target);
  const profile = new ProfileConfig(target);
  profile.config.profile.nickname = 'first';
  await assert.rejects(profile.save());
  fs.rmSync(target, { recursive: true });
  profile.config.profile.nickname = 'second';
  await profile.save();
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).profile.nickname, 'second');
});

test('afterPrevious waits for the previous save and ignores its failure', async () => {
  const order = [];
  const failed = Promise.reject(new Error('locked'));
  failed.catch(() => {});
  await afterPrevious(failed).then(() => order.push('next'));
  await afterPrevious(undefined).then(() => order.push('first'));
  assert.deepEqual(order, ['next', 'first']);
});

test('atomic JSON writes replace the existing file and leave no temp files', async () => {
  const dir = tempDir('atomic');
  const target = path.join(dir, 'stamp-list.json');
  await atomicWriteJson(target, { version: 1 });
  await atomicWriteJson(target, { version: 2 });
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).version, 2);
  assert.deepEqual(fs.readdirSync(dir), ['stamp-list.json']);
});

test('stamps from listeners are relayed only when they are registered files', async () => {
  const sent = [];
  const broadcasts = [];
  const listener = {};
  const manager = {
    clients: new Map([[listener, { role: 'viewer' }]]),
    sendTo: (_ws, message) => sent.push(message),
    broadcast: (message) => broadcasts.push(message),
    stampConfig: { config: { maxStampBroadcastsPerMinute: 0 }, getCategories: () => [] },
    stampManager: {
      findByUrl: (url) => (url === '/stamps/s_1.png' ? { url, enabled: true } : null),
      updateStampUsage: () => null
    }
  };
  require('../server/websocket-stamp-handlers')(manager);
  for (const filename of ['https://evil.example/x.png', '//evil.example/x.png', '/stamps/unknown.png', '/stamps/../app-settings.json']) {
    await manager.handleStamp(listener, { payload: { filename } });
  }
  assert.equal(broadcasts.length, 0);
  assert.equal(sent.length, 4);
  await manager.handleStamp(listener, { payload: { filename: '/stamps/s_1.png' } });
  assert.deepEqual(broadcasts.map((m) => m.type), ['stamp']);
});

test('only image and video extensions can become stamps', () => {
  const StampHandler = require('../server/stamp-handler');
  const handler = new StampHandler(tempDir('stamps'));
  for (const name of ['a.png', 'a.JPG', 'a.gif', 'a.webp', 'a.mp4', 'https://cdn.discordapp.com/x/y/a.webm?ex=1']) {
    assert.ok(handler.validateStampExtension(name));
  }
  for (const name of ['a.html', 'a.svg', 'a.exe', 'a', 'https://cdn.discordapp.com/x/y/a.htm?x=.png']) {
    assert.throws(() => handler.validateStampExtension(name), /許可されていない|ファイル名/);
  }
});

test('the overlay refuses absolute and protocol-relative stamp URLs', () => {
  const overlay = fs.readFileSync(path.join(__dirname, '..', 'public/js/overlay.js'), 'utf8');
  assert.match(overlay, /\/\^\[a-z\]\[a-z0-9\+\.-\]\*:\/i\.test\(src\) \|\| src\.startsWith\('\/\/'\)/);
});

test('the WebSocket server does not negotiate compression (no small-upload memory blow-up)', async () => {
  const http = require('http');
  const WebSocket = require('ws');
  const WebSocketManager = require('../server/websocket');
  const server = http.createServer();
  const manager = new WebSocketManager(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`, { perMessageDeflate: true });
  await new Promise((resolve, reject) => { client.on('open', resolve); client.on('error', reject); });
  assert.equal(client.extensions, '', 'permessage-deflate must not be accepted');
  client.close();
  manager.close();
  await new Promise((resolve) => server.close(resolve));
});

test('loudness is measured only in ffmpeg mode, one video at a time', async () => {
  let running = 0;
  let peak = 0;
  const measured = [];
  const host = { _socket: { remoteAddress: '127.0.0.1' } };
  const config = { maxFileSize: 50, videoStampNormalize: false, videoStampNormalizeMode: 'ffmpeg' };
  const manager = {
    clients: new Map([[host, { role: 'host' }]]),
    stampDownloadRateLimit: new Map(),
    normalizeAddress: (value) => value,
    sendTo() {},
    broadcast() {},
    stampHandler: {
      stampDir: tempDir('loud'),
      addStampFromDiscord: async (_url, id) => ({ id, url: `/stamps/${id}.mp4`, filename: `${id}.mp4`, fileSizeBytes: 1, isVideo: true }),
      measureLoudnessByStampId: async (id) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running -= 1;
        measured.push(id);
        return -16;
      }
    },
    stampManager: { addStamp: async () => {}, findBySourceUrl: () => null, getStamps: () => [], updateLoudnessByIds: async () => {} },
    stampConfig: { config, canListenerAddStamp: () => true, isFileSizeValid: () => true, getCategories: () => [] }
  };
  require('../server/websocket-stamp-handlers')(manager);
  manager.broadcastStampList = async () => {};
  const add = (n) => manager.handleStampAdd(host, { url: `https://cdn.discordapp.com/a/${n}.mp4` });

  await add(1);
  await manager._loudnessQueue;
  assert.equal(measured.length, 0, 'normalization off: no ffmpeg run');

  config.videoStampNormalize = true;
  config.videoStampNormalizeMode = 'realtime';
  await add(2);
  await manager._loudnessQueue;
  assert.equal(measured.length, 0, 'realtime mode: no ffmpeg run');

  config.videoStampNormalizeMode = 'ffmpeg';
  await Promise.all([add(3), add(4), add(5)]);
  await manager._loudnessQueue;
  assert.equal(measured.length, 3);
  assert.equal(peak, 1, 'measurements run one at a time');
});

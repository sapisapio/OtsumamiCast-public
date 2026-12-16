const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const { createRequire } = require('module');
const sharp = require('sharp');
const apply = require('../server/websocket-stamp-handlers');
const StampHandler = require('../server/stamp-handler');
const StampManager = require('../server/stamp-manager');
const StampConfig = require('../server/stamp-config');
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-offline-'));
  const config = new StampConfig(path.join(dir, 'config.json'));
  const handler = new StampHandler(path.join(dir, 'stamps'), { thumbSize: 64 }); await handler.initialize();
  const store = new StampManager(path.join(dir, 'list.json'), config);
  const manager = { clients: new Map(), stampHandler: handler, stampManager: store, stampConfig: config,
    stampDownloadRateLimit: new Map(), isTrustedClient: (ip) => ip === '127.0.0.1', normalizeAddress: (ip) => ip,
    sendTo: (ws, message) => ws.send(JSON.stringify(message)), broadcast() {}, sendToHosts() {} };
  apply(manager);
  const image = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#2196f3' } }).png().toBuffer();
  t.after(async () => { await store.flushSave(); });
  return { manager, handler, config, store, image, input: { filename: 'test.png', fileData: image.toString('base64') } };
}

test('本体のファイル登録は配信クライアントを作らず、同時重複を除いて一覧と素材を保存する', async (t) => {
  const { manager, handler, input, store } = await fixture(t);
  const results = await Promise.allSettled([manager.addStampFromApp('file', input), manager.addStampFromApp('file', input)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /既に追加/);
  assert.equal(manager.clients.size, 0, '内部の管理要求を配信中として扱わない');
  assert.equal(store.getStamps().length, 1);
  assert.ok(fs.existsSync(path.join(handler.stampDir, store.getStamps()[0].id + '.png')));
  assert.ok(fs.existsSync(path.join(handler.thumbDir, store.getStamps()[0].id + '.png')));
});

test('新しく登録したスタンプが先頭に入り、既存の並びが保存される', async (t) => {
  const { manager, config, store, input } = await fixture(t);
  const existing = ['/stamps/z.png', '/stamps/a.png'];
  await store.addStamp({ id:'a', url:existing[1] });
  await store.addStamp({ id:'z', url:existing[0] });
  const { stamps } = await manager.addStampFromApp('file', input);
  const newest = stamps[0].url;
  assert.ok(!existing.includes(newest));
  assert.deepEqual(stamps.map(stamp => stamp.url), [newest, ...existing]);
  const reopened = new StampManager(store.stampListPath, config);
  await reopened.load();
  assert.deepEqual(reopened.getStamps().map(stamp => stamp.url), [newest, ...existing]);
});

test('本体の登録も拡張子・サイズ・総件数を検査し、失敗した素材を残さない', async (t) => {
  const { manager, config, input, handler } = await fixture(t);
  await assert.rejects(manager.addStampFromApp('file', { ...input, filename: 'bad.html' }));
  config.config.maxFileSize = 0.00001;
  await assert.rejects(manager.addStampFromApp('file', input), /上限/);
  config.config.maxFileSize = 5; config.config.maxStampCount = 1;
  await manager.addStampFromApp('file', input);
  const before = fs.readdirSync(handler.stampDir).sort();
  const other = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#ff0000' } }).png().toBuffer();
  await assert.rejects(manager.addStampFromApp('file', { ...input, fileData: other.toString('base64') }), /上限/);
  assert.deepEqual(fs.readdirSync(handler.stampDir).sort(), before);
  assert.equal(manager.clients.size, 0);
});

test('Discordファイルは設定上限を超えたら受信を打ち切り、途中のファイルを片付ける', async (t) => {
  const { handler } = await fixture(t);
  const https = require('node:https');
  const { Readable } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const url = 'https://cdn.discordapp.com/attachments/test/example.png';
  let headers = { 'content-length': '6' };
  let body = [Buffer.from('abc'), Buffer.from('def')];
  let response;

  t.mock.method(https, 'get', (_url, receive) => {
    const request = new EventEmitter();
    request.setTimeout = () => {};
    queueMicrotask(() => {
      response = Readable.from(body);
      response.headers = headers;
      response.statusCode = 200;
      receive(response);
    });
    return request;
  });

  await assert.rejects(handler.downloadFromDiscord(url, 's_1', 5), /上限/);
  assert.equal(response.destroyed, true);
  assert.equal(fs.existsSync(path.join(handler.stampDir, 's_1.png')), false);

  headers = {};
  await assert.rejects(handler.downloadFromDiscord(url, 's_2', 5), /上限/);
  assert.equal(fs.existsSync(path.join(handler.stampDir, 's_2.png')), false);

  body = [Buffer.from('12345')];
  const downloaded = await handler.downloadFromDiscord(url, 's_3', 5);
  assert.equal(fs.readFileSync(downloaded, 'utf8'), '12345');
});

test('本体のDiscord登録は許可URLだけを受け、リスナーのファイル・URL登録権限を広げない', async (t) => {
  const { manager, config, handler, image, input } = await fixture(t);
  let downloads = 0;
  handler.addStampFromDiscord = async (_url, _id, maxBytes) => {
    assert.equal(maxBytes, config.config.maxFileSize * 1024 * 1024);
    downloads++; const item = await handler.addStampFromBase64('test.png', image.toString('base64')); return { ...item, fileSizeBytes: image.length }; };
  const messages = [], remote = { _socket: { remoteAddress: '198.51.100.1' }, send: (text) => messages.push(JSON.parse(text)) };
  manager.clients.set(remote, { role: 'viewer' });
  await manager.handleStampAddLocal(remote, input);
  await manager.handleStampAdd(remote, { url: 'https://cdn.discordapp.com/attachments/test/test.png' });
  assert.equal(downloads, 0); assert.equal(messages.length, 2);
  await assert.rejects(manager.addStampFromApp('discord', { url: 'https://cdn.discordapp.com.evil.example/test.png' }), /Discord/);
  const result = await manager.addStampFromApp('discord', { url: 'https://cdn.discordapp.com/attachments/test/test.png' });
  assert.equal(result.stamps.length, 1); assert.equal(downloads, 1);
  assert.equal(config.config.listenerAddPermission, 'host-only');
  assert.equal(manager.clients.size, 1); assert.equal(manager.clients.get(remote).role, 'viewer');
  config.config.listenerAddPermission = 'discord-only';
  await manager.handleStampAdd(remote, { url: 'https://cdn.discordapp.com/attachments/test/allowed.png' });
  assert.equal(downloads, 2, '許可したリスナーのDiscord追加は維持する');
  assert.equal(manager.stampManager.getStamps().length, 2);
});

test('フォルダ内の未登録スタンプを元のファイルで追加し、サムネイルを再利用する', async (t) => {
  const { manager, handler, config, store, image } = await fixture(t);
  const inFolder = name => path.join(handler.stampDir, name);
  const known = 's_1.png', recovered = 's_2.png', broken = 's_3.png', noPreview = 's_4.png';
  fs.writeFileSync(inFolder(known), image);
  fs.writeFileSync(inFolder(recovered), image);
  fs.writeFileSync(inFolder(broken), '<!doctype html><title>画像形式の検査</title>');
  fs.writeFileSync(inFolder(noPreview), image);
  fs.writeFileSync(inFolder('s_5.html'), '<html></html>');
  const preview = path.join(handler.thumbDir, recovered);
  fs.writeFileSync(preview, image);
  const previousMtime = fs.statSync(preview).mtimeMs;
  await store.addStamp({ id: 's_1', url: '/stamps/' + known, label: '以前の題名', category: ['old'] });
  config.config.maxStampCount = 2;
  config.config.maxFileSize = 0.00001; // 保存済みの素材には新規アップロードの上限を適用しない。
  assert.ok(image.length > config.config.maxFileSize * 1024 * 1024);

  const result = await manager.importAppStampFolder();
  assert.deepEqual(result, { added: 1, skipped: 0, failed: 0, limited: 2 });
  assert.deepEqual(store.getStamps().map(stamp => stamp.id), ['s_2', 's_1']);
  assert.equal(store.getStampById('s_1').label, '以前の題名');
  assert.deepEqual(store.getStampById('s_1').category, ['old']);
  assert.equal(store.getStampById('s_2').url, '/stamps/' + recovered);
  assert.equal(fs.statSync(preview).mtimeMs, previousMtime);
  assert.deepEqual(fs.readFileSync(inFolder(recovered)), image);

  config.config.maxStampCount = 4;
  assert.deepEqual(await manager.importAppStampFolder(), { added: 1, skipped: 0, failed: 1, limited: 0 });
  assert.ok(fs.existsSync(path.join(handler.thumbDir, noPreview)));
  assert.equal(store.getStamps().length, 3);
  assert.match(fs.readFileSync(inFolder(broken), 'utf8'), /画像形式の検査/);
  assert.equal((await manager.importAppStampFolder()).added, 0);
  assert.equal(JSON.parse(fs.readFileSync(store.stampListPath, 'utf8')).stamps.length, 3);
});

test('本体専用の登録IPCは別窓・外部フレームからの要求を拒否する', async () => {
  const filename = path.join(__dirname, '../ipc/handlers.js'), localRequire = createRequire(filename), module = { exports: {} };
  const handlers = new Map(), main = { webContents: {} }; let calls = 0;
  const mocks = {
    electron: { ipcMain: { on() {}, handle: (key, fn) => handlers.set(key, fn) } },
    '../config/default': { SERVER: { STAMP_DIR: 'unused' } }, '../config/app-settings': { getLocalOrigin: () => 'http://127.0.0.1:8124' },
    './bbs-handlers': { registerBbsHandlers() {} }, './stream-handlers': { registerStreamHandlers() {} }, './prefs-handlers': { registerPrefsHandlers() {} },
    '../windows/res-window': { getWindow: () => null, setOnClosed() {} }, '../windows/stamp-monitor-window': { registerHandlers() {} },
    '../server/index': { ready: Promise.resolve(), getAppStampList: () => { calls++; return []; }, addStampFromApp: () => { calls++; return []; }, importAppStampFolder: () => { calls++; return {}; } }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: (key) => Object.hasOwn(mocks, key) ? mocks[key] : localRequire(key), module, exports: module.exports, console, process });
  module.exports.registerIpcHandlers({ getMainWindow: () => main }, {}, {});
  for (const channel of ['stamp-admin-list', 'stamp-admin-add', 'stamp-admin-import-folder']) {
    const handler = handlers.get(channel);
    await assert.rejects(handler({ sender: {}, senderFrame: { url: 'http://127.0.0.1:8124/res.html' } }), /本体/);
    await assert.rejects(handler({ sender: main.webContents, senderFrame: { url: 'https://evil.example/' } }), /本体/);
    await handler({ sender: main.webContents, senderFrame: { url: 'http://127.0.0.1:8124/' } });
  }
  assert.equal(calls, 3);
});

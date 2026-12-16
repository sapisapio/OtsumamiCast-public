const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const { EventEmitter } = require('events');
const root = path.resolve(__dirname, '..');
const quiet = { log() {}, warn() {}, error() {} };
function load(file, dependencies, globals = {}) {
  const filename = path.join(root, file), localRequire = createRequire(filename);
  const context = { module: { exports: {} }, __dirname: path.dirname(filename), process, console: quiet,
    require: (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : localRequire(name), ...globals };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return context.module.exports;
}

test('連続保存中は同期読み込みを繰り返さず、保存時には外部の変更も取り込む', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-read-count-'));
  const target = path.join(dir, 'app-settings.json');
  fs.writeFileSync(target, JSON.stringify({ port: 7244, prefs: { theme: 'dark' } }));
  let reads = 0, id = 0; const timers = new Map();
  const settings = load('config/app-settings.js', { fs: { ...fs, readFileSync(...args) { reads++; return fs.readFileSync(...args); } } },
    { setTimeout: (fn) => { timers.set(++id, fn); return id; }, clearTimeout: (key) => timers.delete(key) });
  for (let volume = 0; volume < 100; volume++) {
    settings.scheduleSettings(dir, { resViewer: { volume } });
    assert.equal(settings.readSettings(dir).resViewer.volume, volume);
  }
  assert.equal(reads, 1);
  fs.writeFileSync(target, JSON.stringify({ port: 8123, prefs: { theme: 'light' }, external: true }));
  settings.flushSettings();
  assert.equal(reads, 2);
  const saved = JSON.parse(fs.readFileSync(target));
  assert.equal(saved.resViewer.volume, 99);
  assert.equal(saved.port, 8123);
  assert.equal(saved.external, true);
  assert.equal(saved.prefs.theme, 'light');
  assert.equal(timers.size, 0);
});

test('確認画面の準備に何度失敗しても購読を残さず、成功後の受信は1回だけ', async () => {
  const listeners = new Set(); let attempts = 0, updates = 0;
  const rootNode = {}, tools = { classList: { toggle() {} } }, summary = {};
  const api = {
    onChanged(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async getState() { if (++attempts === 1) throw Error('取得失敗'); return { entries: [] }; }
  };
  const source = fs.readFileSync(path.join(root, 'public/js/stamp-monitor/host.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace('export async function', 'async function');
  const context = { document: { getElementById: (id) => ({ hostStampMonitor: rootNode, stampTools: tools, stampToolsSummary: summary })[id] },
    window: { state: { role: 'host' }, electronAPI: { stampMonitor: api } },
    createStampMonitor() { if (attempts === 2) throw Error('描画失敗'); return { update() { updates++; } }; } };
  vm.createContext(context);
  vm.runInContext(source + '\nthis.init = initHostStampMonitor;', context);
  await context.init(); assert.equal(listeners.size, 0);
  await context.init(); assert.equal(listeners.size, 0);
  await context.init(); assert.equal(listeners.size, 1);
  await context.init(); assert.equal(listeners.size, 1);
  const before = updates;
  for (const listener of listeners) listener({ entries: [{ id: 1 }] });
  assert.equal(updates, before + 1);
});

test('両方のpreloadで受信処理を解除できる', () => {
  for (const file of ['preload.js', 'preload-stamp-monitor.js']) {
    const ipc = new EventEmitter(); ipc.sendSync = () => ({}); let api;
    load(file, { electron: { ipcRenderer: ipc, shell: {}, contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } } } });
    const monitor = api.stampMonitor || api; let calls = 0;
    const unsubscribe = monitor.onChanged(() => { calls++; });
    ipc.emit('stamp-monitor-changed', {}, { entries: [] });
    assert.equal(calls, 1);
    unsubscribe(); unsubscribe();
    ipc.emit('stamp-monitor-changed', {}, { entries: [] });
    assert.equal(calls, 1);
    assert.equal(ipc.listenerCount('stamp-monitor-changed'), 0);
  }
});

test('メイン画面以外からはスタンプ履歴にも配信用表示にも書き込めない', () => {
  const listeners = new Map(), records = [], displays = [];
  const main = { webContents: {} }, other = { webContents: {} };
  const origin = 'http://127.0.0.1:8124';
  const handlers = load('ipc/handlers.js', {
    electron: { ipcMain: { on: (channel, fn) => listeners.set(channel, fn), handle() {} } },
    '../config/default': { SERVER: { STAMP_DIR: 'unused' } },
    '../config/app-settings': { getLocalOrigin: () => origin },
    './bbs-handlers': { registerBbsHandlers() {} }, './stream-handlers': { registerStreamHandlers() {} },
    './prefs-handlers': { registerPrefsHandlers() {} },
    '../windows/res-window': { getWindow: () => other, setOnClosed() {} },
    '../windows/stamp-monitor-window': { registerHandlers() {}, record: (payload) => records.push(payload) },
    '../windows/window-security': { isAppPageUrl: (url) => url.startsWith(origin + '/') }
  });
  handlers.registerIpcHandlers({ getMainWindow: () => main }, {}, { sendToOverlay: (...args) => displays.push(args) });
  const send = listeners.get('stamp-send'), payload = { filename: '/stamps/s_1.png' };
  send({ sender: other.webContents, senderFrame: { url: origin + '/res.html' } }, payload);
  send({ sender: main.webContents, senderFrame: { url: 'https://evil.example/' } }, payload);
  assert.equal(records.length, 0); assert.equal(displays.length, 0);
  send({ sender: main.webContents, senderFrame: { url: origin + '/' } }, payload);
  assert.equal(records.length, 1); assert.equal(displays.length, 1);
  assert.equal(displays[0][0], 'stamp-receive');
});

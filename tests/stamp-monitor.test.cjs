const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { createRequire } = require('module');
const { StampMonitorState, stampPath } = require('../server/stamp-monitor-state');

test('スタンプ確認は同じ画像の連続受信も別々に記録し、履歴の件数を制限する', () => {
  const state = new StampMonitorState({ limit: 3, now: () => 1234 });
  const first = state.record({ filename: '/stamps/s_1.png' });
  state.record({ filename: '/stamps/s_1.png' });
  state.record({ filename: '/stamps/s_2.mp4' });
  state.record({ filename: '/stamps/日本語.gif?v=1' });
  const copy = state.snapshot();
  assert.deepEqual(copy.entries.map((item) => item.id), [4, 3, 2]);
  assert.equal(copy.entries[1].video, true);
  assert.equal(copy.entries[0].receivedAt, 1234);
  assert.equal(copy.entries[0].url, '/stamps/' + encodeURIComponent('日本語.gif'));
  copy.entries[0].name = 'changed';
  assert.equal(state.snapshot().entries[0].name, '日本語.gif');
  assert.equal(first.id, 1);
});

test('確認画面へ外部URL、別フォルダ、スクリプトを含む形式を渡さない', () => {
  const state = new StampMonitorState();
  for (const filename of ['https://evil.example/a.png', '//evil.example/a.png', '/images/a.png', '/stamps/../a.png',
    '/stamps/%2e%2e%2fa.png', '/stamps/a%5cb.png', '/stamps/a%00.png', '/stamps/a.svg', '/stamps/a.html', '/stamps/%ZZ.png']) {
    assert.equal(stampPath(filename), null, filename);
    assert.equal(state.record({ filename }), null);
  }
  assert.equal(state.snapshot().entries.length, 0);
  const Handler = require('../server/stamp-handler');
  for (const ext of Handler.prototype.getValidStampExtensions()) assert.ok(stampPath('/stamps/check' + ext), ext);
});

test('届いたお絵かきスタンプは履歴の画像を指し、目印を付けて並べる。形の違うIDは受け付けない', () => {
  const state = new StampMonitorState({ now: () => 5 });
  const id = '1796667541376-' + 'a'.repeat(64);
  const item = state.record({ drawing: id });
  assert.equal(item.url, `/drawing-stamps/${id}.png`);
  assert.equal(item.thumbnail, item.url);
  assert.equal(item.drawing, true);
  assert.equal(item.video, false);
  for (const drawing of ['../x', id + '/..', '1-' + 'a'.repeat(64), 42, 'A'.repeat(78)]) assert.equal(state.record({ drawing }), null);
  assert.equal(state.snapshot().entries.length, 1);
});

test('過去のスタンプを固定中は新着や履歴の入れ替えで表示を変えない', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/stamp-monitor/selection.js'), 'utf8');
  const { StampSelection } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const model = new StampSelection();
  const old = { id: 1 }, latest = { id: 2 };
  model.update([latest, old]);
  assert.equal(model.selected.id, 2);
  model.select(old);
  model.update([{ id: 5 }, { id: 4 }, { id: 3 }]);
  assert.equal(model.selected, old);
  assert.equal(model.pending, 3);
  model.latest();
  assert.equal(model.selected.id, 5);
  assert.equal(model.pending, 0);
  assert.equal(model.following, true);
});

test('確認別窓は読み取り専用で、開き直しても受信履歴と配置を保つ', () => {
  const handlers = new Map(), sent = [];
  let saved = {};
  const main = { webContents: { send: (...args) => sent.push(args) }, isDestroyed: () => false };
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.top = options.alwaysOnTop; this.bounds = { x: 100, y: 100, width: options.width, height: options.height };
      this.webContents = new EventEmitter(); this.webContents.send = (...args) => sent.push(args);
      this.webContents.setWindowOpenHandler = (fn) => { this.openHandler = fn; };
    }
    setMenuBarVisibility() {} isDestroyed() { return !!this.destroyed; } isMinimized() { return false; } focus() {}
    getBounds() { return this.bounds; } isAlwaysOnTop() { return this.top; } setAlwaysOnTop(value) { this.top = value; }
    loadURL(url) { this.url = url; return Promise.resolve(); }
    close() { this.emit('close'); this.destroyed = true; this.emit('closed'); }
  }
  const filename = path.join(__dirname, '../windows/stamp-monitor-window.js'), localRequire = createRequire(filename);
  const fakeSettings = { getLocalOrigin: () => 'http://127.0.0.1:8124', readSettings: () => saved,
    writeSettings: (_dir, patch) => { saved = { ...saved, ...patch }; } };
  const context = { module: { exports: {} }, __dirname: path.dirname(filename), process, console, setTimeout, clearTimeout,
    require: (name) => name === 'electron' ? { BrowserWindow: Window, ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
      screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] } }
      : name === '../config/app-settings' ? fakeSettings : localRequire(name) };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  const monitor = context.module.exports;
  monitor.registerHandlers(() => main, (event) => event.sender === main.webContents);
  const event = { sender: main.webContents };
  assert.throws(() => handlers.get('stamp-monitor-open')({ sender: {} }), /許可/);
  monitor.record({ filename: '/stamps/s_1.png' });
  handlers.get('stamp-monitor-open')(event);
  const first = monitor.getWindow();
  assert.equal(first.options.webPreferences.preload.endsWith('preload-stamp-monitor.js'), true);
  assert.equal(first.options.webPreferences.sandbox, true);
  const popup = { sender: first.webContents, senderFrame: { url: first.url } };
  assert.equal(handlers.get('stamp-monitor-state')(popup).entries.length, 1);
  assert.throws(() => handlers.get('stamp-monitor-state')({ sender: first.webContents, senderFrame: { url: 'https://evil.example/' } }), /許可/);
  assert.equal(first.openHandler({ url: 'https://evil.example/' }).action, 'deny');
  assert.equal(handlers.get('stamp-monitor-top')(popup, true), true);
  assert.throws(() => handlers.get('stamp-monitor-top')(event, true), /許可/);
  first.bounds.width = 800;
  monitor.close();
  monitor.open();
  assert.equal(monitor.getWindow().options.width, 800);
  assert.equal(monitor.getWindow().isAlwaysOnTop(), true);
  assert.equal(monitor.snapshot().entries.length, 1);
  assert.equal(handlers.has('stamp-monitor-send'), false);
  monitor.close();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createRequire } = require('module');
const { EventEmitter } = require('events');
const root = path.join(__dirname, '..');
function load(file, mocks) {
  const filename = path.join(root, file), localRequire = createRequire(filename), module = { exports: {} };
  const context = { require: (name) => Object.hasOwn(mocks, name) ? mocks[name] : localRequire(name), module, exports: module.exports,
    __dirname: path.dirname(filename), console, URL, setTimeout, clearTimeout, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return module.exports;
}
const origin = 'http://127.0.0.1:8124';
const security = { isAppPageUrl: (value) => typeof value === 'string' && value.startsWith(origin + '/'),
  isSafeExternalUrl: (value) => { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } } };

test('外部リンクはsandbox内のshellを使わずIPCへ渡し、不正な形式は渡さない', async () => {
  let api; const calls = [];
  load('preload.js', { electron: { contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
    ipcRenderer: { sendSync: () => ({}), invoke: async (...args) => { calls.push(args); } } } });
  await api.openExternal('https://example.com/');
  assert.equal(calls[0][0], 'open-external'); assert.equal(calls[0][1], 'https://example.com/');
  for (const url of ['javascript:alert(1)', 'file:///C:/test', '不正']) await assert.rejects(api.openExternal(url));
  assert.equal(calls.length, 1);
});

test('外部起動のIPCはアプリ画面かつHTTP/HTTPSだけを許可する', async () => {
  const handlers = new Map(), opened = [];
  const module = load('ipc/handlers.js', {
    electron: { shell: { openExternal: async (url) => opened.push(url) }, ipcMain: { on() {}, handle: (key, fn) => handlers.set(key, fn) } },
    '../config/default': { SERVER: { STAMP_DIR: 'unused' } }, '../config/app-settings': { getLocalOrigin: () => origin },
    './bbs-handlers': { registerBbsHandlers() {} }, './stream-handlers': { registerStreamHandlers() {} }, './prefs-handlers': { registerPrefsHandlers() {} },
    '../windows/res-window': { getWindow: () => null, setOnClosed() {} }, '../windows/stamp-monitor-window': { registerHandlers() {} },
    '../windows/window-security': security
  });
  module.registerIpcHandlers({ getMainWindow: () => null }, {}, {});
  const open = handlers.get('open-external'), app = { senderFrame: { url: origin + '/res.html' } };
  await open(app, 'https://example.com/');
  assert.throws(() => open({ senderFrame: { url: 'https://evil.example/' } }, 'https://example.com/'), /HTTP/);
  for (const url of ['javascript:alert(1)', 'file:///C:/test', '不正']) assert.throws(() => open(app, url), /HTTP/);
  assert.deepEqual(opened, ['https://example.com/']);
});

test('文字選択のメニューはコピーと明示操作での検索を用意し、危険なリンクを開かない', async () => {
  const wc = new EventEmitter(), opened = [], copied = []; let menu;
  const { attachTextActions } = load('windows/text-actions.js', {
    electron: { Menu: { buildFromTemplate: (items) => { menu = items; return { popup() {} }; } },
      shell: { openExternal: async (url) => opened.push(url) }, clipboard: { writeText: (text) => copied.push(text) } },
    './window-security': security
  });
  attachTextActions({ webContents: wc });
  const selected = 'テスト & q=別の文字';
  wc.emit('context-menu', {}, { selectionText: selected, editFlags: { canCopy: true }, linkURL: 'javascript:alert(1)' });
  assert.equal(menu[0].role, 'copy'); assert.equal(menu[0].enabled, true);
  assert.equal(menu.length, 2); assert.equal(opened.length, 0);
  await menu[1].click();
  assert.equal(new URL(opened[0]).searchParams.get('q'), selected);
  wc.emit('context-menu', {}, { linkURL: 'https://example.com/path?q=1' });
  await menu[0].click(); menu[1].click();
  assert.equal(opened[1], 'https://example.com/path?q=1');
  assert.equal(copied[0], 'https://example.com/path?q=1');
});

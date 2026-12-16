// Electron の窓の守り（窓の設定・CSP・preload が渡す機能・権限）を確かめる
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const security = require('../windows/window-security');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('すべての窓が contextIsolation・sandbox を付け、nodeIntegration を切っている', () => {
  const dir = path.join(root, 'windows');
  let count = 0;
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const match of source.matchAll(/webPreferences:\s*\{([\s\S]*?)\}/g)) {
      count += 1;
      const prefs = match[1];
      assert.match(prefs, /contextIsolation:\s*true/, `${file} の contextIsolation`);
      assert.match(prefs, /sandbox:\s*true/, `${file} の sandbox`);
      assert.doesNotMatch(prefs, /nodeIntegration:\s*true|webSecurity:\s*false|webviewTag:\s*true/, `${file} の危ない設定`);
    }
  }
  // 動画の窓（同時視聴用）はやめたので8つ
  assert.ok(count >= 8, '窓の数が少なすぎる（探し方が壊れていないか）');
});

test('アプリの画面は埋め込みのスクリプトを許さない（CSP と onclick など）', () => {
  const dir = path.join(root, 'public');
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(html, /\son[a-z]+="/, `${file} に onclick などがある`);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, `${file} に埋め込みのスクリプトがある`);
    const csp = html.match(/Content-Security-Policy" content="([^"]*)"/);
    if (csp) assert.doesNotMatch(csp[1].match(/script-src[^;]*/)?.[0] || '', /unsafe-inline|unsafe-eval/, `${file} の script-src`);
  }
});

test('preload は決まった名前にしかオーバーレイへ送らせず、使わない機能を渡さない', () => {
  const source = read('preload.js');
  assert.match(source, /if \(!OVERLAY_CHANNELS\.has\(channel\)\) return;/);
  for (const removed of ['listStamps', 'openStampFolder', 'sendVideoCommand', 'closeOverlay', 'onSyncVideo']) {
    assert.ok(!source.includes(removed), `${removed} が残っている`);
  }
  // 画面から送っている名前は、すべて許可の一覧に入っている
  const allowed = new Set([...source.match(/OVERLAY_CHANNELS = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
  const used = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        for (const m of fs.readFileSync(full, 'utf8').matchAll(/sendToOverlay\('([^']+)'/g)) used.add(m[1]);
      }
    }
  };
  walk(path.join(root, 'public', 'js'));
  assert.ok(used.size > 5);
  for (const channel of used) assert.ok(allowed.has(channel), `${channel} が許可の一覧に無い`);
  // 同時視聴の動画の窓はやめた
  assert.ok(!fs.existsSync(path.join(root, 'preload-video.js')));
  assert.ok(!fs.existsSync(path.join(root, 'windows', 'video-window.js')));
  assert.doesNotMatch(source, /openVideoWindow/);
  const files = JSON.parse(read('package.json')).build.files;
  assert.ok(!files.includes('preload-video.js'));
  assert.ok(files.includes('preload-overlay.js'));
});

test('権限はマイク・全画面・コピーなど必要なものだけ、アプリの画面にだけ許す', () => {
  const app = security.localPagePrefixes()[0] + 'index.html';
  const outside = 'https://example.com/';
  assert.equal(security.permissionAllowed('media', { mediaTypes: ['audio'], requestingUrl: app }), true);
  assert.equal(security.permissionAllowed('media', { mediaTypes: ['audio', 'video'], requestingUrl: app }), false);
  assert.equal(security.permissionAllowed('media', { mediaTypes: ['audio'], requestingUrl: outside }), false);
  assert.equal(security.permissionAllowed('clipboard-sanitized-write', {}, app), true);
  assert.equal(security.permissionAllowed('fullscreen', { requestingUrl: 'https://www.youtube.com/embed/x' }), true);
  for (const name of ['geolocation', 'notifications', 'midiSysex', 'openExternal', 'pointerLock', 'display-capture']) {
    assert.equal(security.permissionAllowed(name, {}, app), false, name);
  }
});

test('すべての窓に共通の守り：別の窓・外のページ・webview を止める', () => {
  const app = new EventEmitter();
  let permission;
  const session = { setPermissionRequestHandler: (handler) => { permission = handler; } };
  security.installWindowGuards(app, session);
  const contents = new EventEmitter();
  let openHandler;
  contents.setWindowOpenHandler = (handler) => { openHandler = handler; };
  contents.getURL = () => 'https://example.com/';
  app.emit('web-contents-created', {}, contents);
  assert.deepEqual(openHandler({ url: 'https://example.com/' }), { action: 'deny' });
  const navigate = (url) => { const event = { prevented: false, preventDefault() { this.prevented = true; } }; contents.emit('will-navigate', event, url); return event.prevented; };
  assert.equal(navigate('https://example.com/'), true);
  assert.equal(navigate('file:///C:/Windows/win.ini'), true);
  assert.equal(navigate(security.localPagePrefixes()[0] + 'index.html'), false);
  const attach = { prevented: false, preventDefault() { this.prevented = true; } };
  contents.emit('will-attach-webview', attach);
  assert.equal(attach.prevented, true);
  let answer;
  permission(contents, 'media', (value) => { answer = value; }, { mediaTypes: ['audio'] });
  assert.equal(answer, false, '外のページからのマイクは断る');
});

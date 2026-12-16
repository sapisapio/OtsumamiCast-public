// 表の入口（リスナーが使う WebSocket と HTTP）で、受け取る値・返す文・回数を確かめる
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');
const WebSocketManager = require('../server/websocket');
const { safeErrorMessage, clampText, errorHandler } = require('../server/public-safety');

// 表の入口と自分用の入口の2つを持つ、実際と同じ形のサーバー
async function startManager() {
  const publicServer = http.createServer();
  const localServer = http.createServer();
  const manager = new WebSocketManager(publicServer);
  manager.attach(localServer, 'local');
  manager.hasLocalEntrance = true;
  await Promise.all([publicServer, localServer].map((s) => new Promise((resolve) => s.listen(0, '127.0.0.1', resolve))));
  const connect = (server) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    ws.received = [];
    ws.on('message', (data) => ws.received.push(JSON.parse(data.toString())));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
  const stop = async () => {
    manager.close();
    await Promise.all([publicServer, localServer].map((s) => new Promise((resolve) => s.close(resolve))));
  };
  return { manager, connect, publicServer, localServer, stop };
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('listener error messages never show folders or system error codes', () => {
  assert.equal(safeErrorMessage(new Error('不正なリアクションです')), '不正なリアクションです');
  const fallback = '処理に失敗しました';
  for (const message of [
    "ENOENT: no such file or directory, open 'C:\\Users\\someone\\stamps\\a.png'",
    'failed at /home/user/app/server/x.js',
    'Cannot find node_modules/sharp',
    'x'.repeat(300)
  ]) assert.equal(safeErrorMessage(new Error(message)), fallback, message);
  const system = new Error('接続できません');
  system.code = 'ECONNRESET';
  assert.equal(safeErrorMessage(system), fallback);
  assert.equal(safeErrorMessage(null, 'だめ'), 'だめ');
  assert.equal(clampText('abcdef', 3), 'abc…');
  assert.equal(clampText(42, 3), '');
});

test('the last HTTP handler answers with only a status code', () => {
  let status = 0;
  let body = 'unset';
  const res = { headersSent: false, status(code) { status = code; return this; }, end(text) { body = text; } };
  const original = console.error;
  console.error = () => {};
  try {
    errorHandler(Object.assign(new Error('C:\\secret\\path'), { status: 400 }), {}, res, () => {});
    assert.equal(status, 400);
    assert.equal(body, undefined);
    errorHandler(new Error('boom'), {}, res, () => {});
    assert.equal(status, 500);
  } finally {
    console.error = original;
  }
});

test('a listener cannot name a role other than viewer, and long room names are cut', async () => {
  const { manager, connect, publicServer, localServer, stop } = await startManager();
  try {
    const host = await connect(localServer);
    host.send(JSON.stringify({ type: 'join', role: 'host' }));
    await wait(50);
    const listener = await connect(publicServer);
    listener.send(JSON.stringify({ type: 'join', role: 'admin', roomId: 'r'.repeat(5000) }));
    await wait(80);
    const roles = [...manager.clients.values()].map((info) => info.role).sort();
    assert.deepEqual(roles, ['host', 'viewer']);
    const joined = listener.received.find((m) => m.type === 'joined');
    assert.equal(joined.role, 'viewer');
    assert.equal(joined.roomId.length, 64);
    // 表の入口からは、配信者を名乗っても配信者にならない
    listener.send(JSON.stringify({ type: 'join', role: 'host' }));
    await wait(50);
    assert.equal([...manager.clients.values()].filter((info) => info.role === 'host').length, 1);
    host.close();
    listener.close();
  } finally {
    await stop();
  }
});

test('接続時のVcast設定と状態は配信者にだけ送る', async () => {
  const { manager, connect, publicServer, localServer, stop } = await startManager();
  manager.vcastConfig = { getAll: () => ({ enabled: false }) };
  manager.vcastState = { getState: () => ({ totalPoints: 0 }) };
  try {
    const host = await connect(localServer);
    host.send(JSON.stringify({ type: 'join', role: 'host' }));
    await wait(50);
    const listener = await connect(publicServer);
    listener.send(JSON.stringify({ type: 'join', role: 'viewer' }));
    await wait(50);
    assert.ok(listener.received.some(message => message.type === 'joined'));
    for (const type of ['vcast-config', 'vcast-state']) {
      assert.ok(host.received.some(message => message.type === type));
      assert.ok(!listener.received.some(message => message.type === type));
    }
  } finally {
    await stop();
  }
});

test('joining over and over is limited per connection', async () => {
  const { connect, publicServer, localServer, stop } = await startManager();
  try {
    const host = await connect(localServer);
    host.send(JSON.stringify({ type: 'join', role: 'host' }));
    await wait(50);
    const listener = await connect(publicServer);
    for (let i = 0; i < 15; i += 1) listener.send(JSON.stringify({ type: 'join', role: 'viewer' }));
    await wait(150);
    assert.equal(listener.received.filter((m) => m.type === 'joined').length, 10);
    assert.ok(listener.received.some((m) => m.type === 'error' && m.message === '送信が速すぎます'));
    host.close();
    listener.close();
  } finally {
    await stop();
  }
});

test('messages beyond the per-second limit from the public entrance are dropped unread', () => {
  const manager = new WebSocketManager(null);
  const original = console.warn;
  console.warn = () => {};
  try {
    const ws = { _socket: { remoteAddress: '203.0.113.5' } };
    let accepted = 0;
    for (let i = 0; i < 400; i += 1) if (manager.acceptPublicMessage(ws)) accepted += 1;
    assert.equal(accepted, 150);
    ws.publicMessageCount.start -= 1000;
    assert.equal(manager.acceptPublicMessage(ws), true);
  } finally {
    console.warn = original;
    manager.close();
  }
});

test('a slow public connection cannot accumulate broadcasts while other viewers still receive them', () => {
  const manager = new WebSocketManager(null);
  const received = [];
  let disconnected = false;
  const slow = { entrance: 'public', readyState: WebSocket.OPEN, bufferedAmount: 4 * 1024 * 1024,
    send() { assert.fail('slow connection queued another message'); },
    terminate() { disconnected = true; } };
  const viewer = { entrance: 'public', readyState: WebSocket.OPEN, bufferedAmount: 0,
    send: payload => received.push(JSON.parse(payload)) };
  manager.clients.set(slow, { role: 'viewer' });
  manager.clients.set(viewer, { role: 'viewer' });
  try {
    manager.broadcast({ type: 'roomClosed' });
    assert.equal(disconnected, true);
    assert.deepEqual(received, [{ type: 'roomClosed' }]);
  } finally {
    manager.clients.clear();
    manager.close();
  }
});

test('only the checked stamp filename is relayed, not extra fields from the listener', async () => {
  const broadcasts = [];
  const listener = {};
  const manager = {
    clients: new Map([[listener, { role: 'viewer' }]]),
    sendTo() {},
    broadcast: (message) => broadcasts.push(message),
    stampConfig: { config: { maxStampBroadcastsPerMinute: 0 }, getCategories: () => [] },
    stampManager: { findByUrl: (url) => (url === '/stamps/s_1.png' ? { url, enabled: true } : null), updateStampUsage: () => null }
  };
  require('../server/websocket-stamp-handlers')(manager);
  await manager.handleStamp(listener, { payload: { filename: '/stamps/s_1.png', html: '<img onerror=x>', big: 'x'.repeat(1000) } });
  assert.deepEqual(broadcasts[0].payload, { filename: '/stamps/s_1.png' });
  await manager.handleStamp(listener, { payload: { filename: 'http://127.0.0.1:7244/stamps/s_1.png?v=1' } });
  assert.deepEqual(broadcasts[1].payload, { filename: '/stamps/s_1.png' });
  manager.stampManager = null;
  await manager.handleStamp(listener, { payload: { filename: '/stamps/s_1.png' } });
  await manager.handleStamp(listener, { payload: { filename: '/stamps/s_1.png?' + 'x'.repeat(3000) } });
  assert.equal(broadcasts.length, 2);
});

test('a video request URL is read strictly and rebuilt from the video id only', () => {
  const { parseVideoId } = require('../server/video-request');
  assert.equal(parseVideoId('https://youtu.be/abcdefghijk?' + 'x'.repeat(100)), 'abcdefghijk');
  assert.equal(parseVideoId('https://www.youtube.com/watch?v=abcdefghijk&t=10'), 'abcdefghijk');
  assert.equal(parseVideoId('https://youtu.be/abcdefghijk' + 'x'.repeat(3000)), null);
  assert.equal(parseVideoId({ toString: () => 'abcdefghijk' }), null);
  assert.equal(parseVideoId('https://evil.example/watch?v=abcdefghijk'), null);
  assert.equal(parseVideoId('javascript:alert(1)//youtu.be/abcdefghijk'), null);
});

test('a tip name that is not text is refused without breaking', async () => {
  const sent = [];
  const listener = { _socket: { remoteAddress: '203.0.113.9' } };
  const manager = {
    clients: new Map([[listener, { role: 'viewer' }]]),
    ohinerimakiConfig: { addNotification: async () => { throw new Error('should not save'); } },
    ohinerimakiRateLimit: new Map(),
    sendTo: (_ws, message) => sent.push(message),
    sendToHosts() {}
  };
  require('../server/websocket-extra-handlers')(manager);
  await manager.handleOhinerimakiBell(listener, { name: ['a'], icon: 'gift' });
  await manager.handleOhinerimakiBell(listener, { name: 12, icon: 'gift' });
  assert.deepEqual(sent.map((m) => m.message), ['名前を入力してください', '名前を入力してください']);
});

test('saved tip notices are capped at 500, keeping the newest', async () => {
  const OhinerimakiConfig = require('../server/ohinerimaki-config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-tips-'));
  const config = new OhinerimakiConfig(path.join(dir, 'c.json'), path.join(dir, 'n.json'));
  config.notifications = Array.from({ length: 500 }, (_, i) => ({ id: String(i) }));
  await config.addNotification({ id: 'new' });
  assert.equal(config.notifications.length, 500);
  assert.equal(config.notifications[0].id, '1');
  assert.equal(config.notifications.at(-1).id, 'new');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'n.json'), 'utf8')).length, 500);
});

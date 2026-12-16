const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { MonitorState } = require('../server/monitor-state');
const { LanMonitor, sameSubnet } = require('../server/lan-monitor');

test('スマホ共有はレスの更新・重複・読み位置を保持し、最大200件に制限する', () => {
  const state = new MonitorState(), info = { url: 'https://example.com/1', title: '確認', secret: '除外' };
  state.setReplies(info, Array.from({ length: 220 }, (_, i) => ({ number: i + 1, body: String(i), secret: '除外' })), true);
  let snap = state.snapshot();
  assert.equal(snap.replies.responses.length, 200);
  assert.equal(snap.replies.responses[0].number, 21);
  assert.equal(snap.replies.info.secret, undefined);
  assert.equal(snap.replies.responses[0].secret, undefined);
  state.setReplies(info, [{ number: 220, body: '更新' }, { number: -1 }]);
  state.setCurrent({ url: '別スレ', number: 219 });
  assert.equal(state.snapshot().replies.currentNumber, 0);
  state.setCurrent({ url: info.url, number: 219 });
  snap = state.snapshot();
  assert.equal(snap.replies.currentNumber, 219);
  assert.equal(snap.replies.responses.at(-1).body, '更新');
  snap.replies.responses.at(-1).body = '破壊';
  assert.equal(state.snapshot().replies.responses.at(-1).body, '更新');
  state.setReplies({ url: 'https://example.com/2' }, [{ number: 1, body: '新スレ' }]);
  assert.equal(state.snapshot().replies.responses.length, 1);
  assert.equal(state.snapshot().replies.currentNumber, 0);
  state.setReplies(null, [], true);
  assert.equal(state.snapshot().replies.responses.length, 0);
});

test('スマホ共有のスタンプも40件までで、無効な受信では更新しない', () => {
  const state = new MonitorState();
  state.recordStamp({ filename: 'https://example.com/x.png' });
  assert.equal(state.snapshot().revision, 0);
  for (let i = 0; i < 45; i++) state.recordStamp({ filename: '/stamps/x.png' });
  assert.equal(state.snapshot().stamps.entries.length, 40);
  assert.equal(state.snapshot().stamps.entries[0].id, 45);
});

test('LANの範囲は選択した接続のサブネットに限定する', () => {
  const network = { address: '192.168.1.5', netmask: '255.255.255.0' };
  assert.equal(sameSubnet('::ffff:192.168.1.20', network), true);
  for (const remote of ['192.168.2.20', '8.8.8.8', '::1', '不正']) assert.equal(sameSubnet(remote, network), false);
  assert.equal(sameSubnet('192.168.1.20', null), false);
  assert.equal(sameSubnet('8.8.8.8', { address: '192.168.1.5', netmask: '0.0.0.0' }), false);
});

test('LAN確認は鍵のある閲覧だけを許可し、停止・再開始で接続を失効する', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-lan-'));
  fs.writeFileSync(path.join(dir, '確認.png'), '0123456789');
  fs.writeFileSync(path.join(dir, 'secret.json'), '{"secret":true}');
  const state = new MonitorState();
  const monitor = new LanMonitor({ state, stampDir: dir, interfaces: () => [{ name: 'テスト', address: '127.0.0.1', netmask: '255.0.0.0' }] });
  t.after(async () => { await monitor.stop(); for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file)); fs.rmdirSync(dir); });
  assert.equal(monitor.info().enabled, false);
  await assert.rejects(monitor.start('0.0.0.0'));
  const info = await monitor.start('127.0.0.1');
  assert.equal(info.enabled, true);
  assert.match(info.qr, /^data:image\/png;base64,/);
  assert.equal((await monitor.start('127.0.0.1')).url, info.url);
  const url = new URL(info.url), origin = url.origin, key = url.hash.slice(5);
  assert.equal((await fetch(origin + '/monitor/')).status, 200);
  assert.equal((await fetch(origin + '/monitor/events')).status, 401);
  assert.equal((await fetch(origin + '/monitor/session', { method: 'POST', headers: { Authorization: 'Bearer ' + 'x'.repeat(48) } })).status, 401);
  const login = await fetch(origin + '/monitor/session', { method: 'POST', headers: { Authorization: 'Bearer ' + key } });
  assert.equal(login.status, 204);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const headers = { Cookie: cookie };
  assert.equal((await fetch(origin + '/monitor/session', { method: 'POST', headers: { Authorization: 'Bearer ' + key, Origin: 'https://evil.example' } })).status, 403);
  assert.equal(await new Promise((resolve, reject) => {
    http.get(origin + '/monitor/', { headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  }), 404);
  for (const route of ['/api/stamps', '/api/settings', '/index.html', '/monitor/assets/main.js', '/monitor/stamps/secret.json', '/monitor/stamps/%2e%2e%2fsecret.json']) {
    assert.equal((await fetch(origin + route, { headers })).status, 404, route);
  }
  assert.equal((await fetch(origin + '/monitor/assets/lan-monitor/page.js')).status, 200);
  const media = await fetch(origin + '/monitor/stamps/' + encodeURIComponent('確認.png'), { headers: { ...headers, Range: 'bytes=2-5' } });
  assert.equal(media.status, 206);
  assert.equal(await media.text(), '2345');
  const controller = new AbortController();
  const events = await fetch(origin + '/monitor/events', { headers, signal: controller.signal });
  const reader = events.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /"responses":\[\]/);
  state.setReplies({ url: 'https://example.com/1', title: '共有' }, [{ number: 1, body: '<script>表示は文字列</script>' }]);
  const next = await Promise.race([reader.read(), new Promise((_, reject) => { const timer = setTimeout(() => reject(Error('配信が届かない')), 2000); timer.unref(); })]);
  assert.match(new TextDecoder().decode(next.value), /表示は文字列/);
  assert.equal(monitor.clients.size, 1);
  controller.abort();
  await monitor.stop();
  assert.equal(monitor.info().enabled, false);
  assert.equal(state.listenerCount('change'), 0);
  const restarted = await monitor.start('127.0.0.1');
  assert.notEqual(new URL(restarted.url).hash, url.hash);
  assert.equal((await fetch(new URL(restarted.url).origin + '/monitor/session', { method: 'POST', headers: { Authorization: 'Bearer ' + key } })).status, 401);
});

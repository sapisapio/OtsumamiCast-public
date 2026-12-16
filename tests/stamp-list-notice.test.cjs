// スタンプ一覧の送り方：新しい画面には「変わった」の知らせだけ、一覧は圧縮して取りに来る。
// 古い画面には今までどおり一覧をまるごと送る。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const root = path.resolve(__dirname, '..');
async function freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const port = s.address().port; await new Promise(r => s.close(r)); return port; }
async function until(fn) { const end = Date.now() + 10000; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 25)); } throw Error('Timed out'); }
function connect(port, join) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const messages = [];
    socket.on('message', x => messages.push(JSON.parse(x)));
    socket.on('error', reject);
    socket.on('open', () => { socket.send(JSON.stringify({ type: 'join', roomId: 'otsumamicast', ...join })); resolve({ socket, messages }); });
  });
}
// 圧縮の有無を自分で見るため、fetch ではなく http で生の応答を受け取る
function getRaw(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: { 'accept-encoding': 'gzip' } }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw;
        resolve({ status: res.statusCode, headers: res.headers, rawLength: raw.length, json: JSON.parse(body.toString('utf8')) });
      });
    }).on('error', reject);
  });
}

test('スタンプ一覧：知らせで受け取る画面と、まるごと受け取る古い画面', { timeout: 30000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-stamplist-'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  fs.mkdirSync(path.join(dir, 'stamps', 'thumbs'), { recursive: true });
  const stamps = Array.from({ length: 200 }, (_, i) => ({ id: `s_${i}`, url: `/stamps/s_${i}.png`, thumbUrl: `/stamps/thumbs/s_${i}.png`, category: [], addedIp: 'PRIVATE_IP', sourceUrl: 'PRIVATE_SOURCE', createdAt: i }));
  fs.writeFileSync(path.join(dir, 'stamp-list.json'), JSON.stringify({ version: 1, stamps }));
  let output = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', OTS_USER_DATA: dir }, windowsHide: true });
  child.stdout.on('data', x => output += x); child.stderr.on('data', x => output += x);
  t.after(() => child.kill());
  await until(async () => { if (child.exitCode !== null) throw Error(output); try { return (await fetch(origin + '/')).ok && /自分用の入口/.test(output); } catch { return false; } });
  const localPort = Number(output.match(/自分用の入口: http:\/\/127\.0\.0\.1:(\d+)/)[1]);

  const host = await connect(localPort, { role: 'host', stampListMode: 'notice' });
  t.after(() => host.socket.terminate());
  await until(() => host.messages.some(x => x.type === 'joined'));
  const fresh = await connect(port, { role: 'viewer', stampListMode: 'notice' });
  const old = await connect(port, { role: 'viewer' });
  t.after(() => { fresh.socket.terminate(); old.socket.terminate(); });
  await until(() => fresh.messages.some(x => x.type === 'stamp-list-changed') && old.messages.some(x => x.type === 'stamp-list'));

  // 新しい画面には一覧そのものは来ない。古い画面には今までどおり来る
  assert.equal(fresh.messages.some(x => x.type === 'stamp-list'), false);
  const version = fresh.messages.find(x => x.type === 'stamp-list-changed').version;
  assert.match(version, /^[0-9a-f]{8}\.\d+\.[0-9a-z]+$/);

  // 表の入口から取りに行ける。圧縮されていて、内部の項目（追加した人のIPなど）は入らない
  const list = await getRaw(`${origin}/api/public/stamp-list`);
  assert.equal(list.status, 200);
  assert.equal(list.headers['content-encoding'], 'gzip');
  assert.equal(list.json.version, version);
  assert.equal(list.json.stamps.length, 200);
  assert.equal(list.json.stamps[0].addedIp, undefined);
  assert.equal(list.json.stamps[0].sourceUrl, undefined);
  assert.ok(Array.isArray(list.json.categories));
  const plainLength = Buffer.byteLength(JSON.stringify(list.json));
  assert.ok(list.rawLength < plainLength / 3, `圧縮後 ${list.rawLength} / 元 ${plainLength}`);

  // 手元と同じ版なら、一覧は返さない
  const same = await getRaw(`${origin}/api/public/stamp-list?have=${encodeURIComponent(version)}`);
  assert.equal(same.json.unchanged, true);
  assert.equal(same.json.stamps, undefined);

  // カテゴリを付けると、新しい画面には知らせだけ、古い画面には一覧が届く
  const oldCount = old.messages.filter(x => x.type === 'stamp-list').length;
  const freshCount = fresh.messages.filter(x => x.type === 'stamp-list-changed').length;
  host.socket.send(JSON.stringify({ type: 'stamp-category-add', urls: ['/stamps/s_1.png'], category: 'joy' }));
  await until(() => fresh.messages.filter(x => x.type === 'stamp-list-changed').length > freshCount);
  await until(() => old.messages.filter(x => x.type === 'stamp-list').length > oldCount);
  assert.equal(fresh.messages.some(x => x.type === 'stamp-list'), false);
  const next = fresh.messages.filter(x => x.type === 'stamp-list-changed').at(-1).version;
  assert.notEqual(next, version);
  const after = await getRaw(`${origin}/api/public/stamp-list?have=${encodeURIComponent(version)}`);
  assert.deepEqual(after.json.stamps.find(s => s.id === 's_1').category, ['joy']);

  // 同じ相手が1分に何度も取りに来たら断る（表の入口だけ。自分用の入口は数えない）
  let status = 200;
  for (let i = 0; i < 40 && status === 200; i += 1) status = (await fetch(`${origin}/api/public/stamp-list`)).status;
  assert.equal(status, 429);
  assert.equal((await fetch(`http://127.0.0.1:${localPort}/api/public/stamp-list`)).status, 200);
});

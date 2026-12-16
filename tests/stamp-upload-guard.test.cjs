// ファイルからのスタンプ追加は配信者（このPCの入口）だけ。
// リスナーの画面からボタンを消すだけでなく、改造した画面から直接送っても登録されないこと。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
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
// 1x1 の PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

test('リスナーからはファイルのスタンプを追加できない（配信者を名乗っても）', { timeout: 30000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-upload-'));
  const port = await freePort();
  fs.mkdirSync(path.join(dir, 'stamps', 'thumbs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'stamp-list.json'), JSON.stringify({ version: 1, stamps: [] }));
  let output = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', OTS_USER_DATA: dir }, windowsHide: true });
  child.stdout.on('data', x => output += x); child.stderr.on('data', x => output += x);
  t.after(() => child.kill());
  await until(async () => { if (child.exitCode !== null) throw Error(output); try { return (await fetch(`http://127.0.0.1:${port}/`)).ok && /自分用の入口/.test(output); } catch { return false; } });
  const localPort = Number(output.match(/自分用の入口: http:\/\/127\.0\.0\.1:(\d+)/)[1]);
  const count = async () => (await (await fetch(`http://127.0.0.1:${localPort}/api/public/stamp-list`)).json()).stamps.length;

  const host = await connect(localPort, { role: 'host' });
  t.after(() => host.socket.terminate());
  await until(() => host.messages.some(x => x.type === 'joined'));

  const upload = { type: 'stamp-add-local', filename: 'x.png', fileData: PNG };
  // リスナーとして入ったまま送る
  const viewer = await connect(port, { role: 'viewer' });
  t.after(() => viewer.socket.terminate());
  await until(() => viewer.messages.some(x => x.type === 'joined'));
  viewer.socket.send(JSON.stringify(upload));
  await until(() => viewer.messages.some(x => x.type === 'error'));
  // 表の入口から配信者を名乗っても、配信者にはなれず、追加もできない
  const fake = await connect(port, { role: 'host' });
  t.after(() => fake.socket.terminate());
  await until(() => fake.messages.some(x => x.type === 'error' || x.type === 'joined'));
  fake.socket.send(JSON.stringify(upload));
  await new Promise(r => setTimeout(r, 500));
  assert.equal(await count(), 0);
  assert.equal(fs.readdirSync(path.join(dir, 'stamps')).filter(name => name !== 'thumbs').length, 0);

  // 配信者（このPCの入口）からは追加できる（同じ送り方で、守りが効いていることを確かめるため）
  host.socket.send(JSON.stringify(upload));
  await until(async () => (await count()) === 1);
});

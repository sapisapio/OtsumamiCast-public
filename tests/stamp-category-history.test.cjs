// カテゴリ：リスナーの作成・削除は許可制、名前は10文字まで、30個まで、
// 操作は履歴に残り、配信者は「元に戻す」「この時点まで戻す」ができる。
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
// 送ってから、その種類の返事（またはエラー）が新しく1つ届くまで待つ
async function ask(client, message, types) {
  const before = client.messages.length;
  client.socket.send(JSON.stringify(message));
  await until(() => client.messages.slice(before).some(x => types.includes(x.type)));
  return client.messages.slice(before).find(x => types.includes(x.type));
}

test('カテゴリ：許可・名前の決まり・履歴と元に戻す', { timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-stampcat-'));
  const port = await freePort();
  fs.mkdirSync(path.join(dir, 'stamps', 'thumbs'), { recursive: true });
  const stamps = Array.from({ length: 150 }, (_, i) => ({ id: `s_${i}`, url: `/stamps/s_${i}.png`, thumbUrl: `/stamps/thumbs/s_${i}.png`, category: [], createdAt: i }));
  fs.writeFileSync(path.join(dir, 'stamp-list.json'), JSON.stringify({ version: 1, stamps }));
  let output = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', OTS_USER_DATA: dir }, windowsHide: true });
  child.stdout.on('data', x => output += x); child.stderr.on('data', x => output += x);
  t.after(() => child.kill());
  await until(async () => { if (child.exitCode !== null) throw Error(output); try { return (await fetch(`http://127.0.0.1:${port}/`)).ok && /自分用の入口/.test(output); } catch { return false; } });
  const localPort = Number(output.match(/自分用の入口: http:\/\/127\.0\.0\.1:(\d+)/)[1]);
  const local = `http://127.0.0.1:${localPort}`;
  const listUrl = `${local}/api/public/stamp-list`;
  const categories = async () => (await (await fetch(listUrl)).json()).categories;
  const stampCats = async (id) => (await (await fetch(listUrl)).json()).stamps.find(s => s.id === id).category;
  const saveAll = (body) => fetch(`${local}/api/stamp-config/save-all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const host = await connect(localPort, { role: 'host', stampListMode: 'notice' });
  const viewer = await connect(port, { role: 'viewer', stampListMode: 'notice' });
  t.after(() => { host.socket.terminate(); viewer.socket.terminate(); });
  await until(() => host.messages.some(x => x.type === 'joined') && viewer.messages.some(x => x.type === 'stamp-config'));

  // 最初はリスナーの作成を許さない（今までと同じ）
  assert.equal(viewer.messages.find(x => x.type === 'stamp-config').config.listenerCategoryPermission, 'none');
  assert.equal(viewer.messages.find(x => x.type === 'stamp-config').config.stampListPageSize, 30);
  let reply = await ask(viewer, { type: 'stamp-category-def-add', label: 'ねこ' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');

  // 設定の値は決まったものだけ
  assert.equal((await saveAll({ listenerCategoryPermission: 'all' })).status, 400);
  assert.equal((await saveAll({ stampListPageSize: 7 })).status, 400);
  assert.equal((await saveAll({ listenerCategoryPermission: 'create', stampListPageSize: 50 })).status, 200);
  await until(() => viewer.messages.filter(x => x.type === 'stamp-config').at(-1).config.listenerCategoryPermission === 'create');

  // 作成だけ許可：作れる（スタンプを入れて作る）が、消せない。IDはサーバーが付ける
  reply = await ask(viewer, { type: 'stamp-category-def-add', id: 'joy', label: '  ねこ​ ', urls: ['/stamps/s_1.png', '/stamps/s_2.png'] }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'stamp-category-recorded');
  const cat = (await categories()).find(c => c.label === 'ねこ');
  assert.ok(cat, '名前の前後の空白と見えない文字は取り除く');
  assert.notEqual(cat.id, 'joy');
  assert.deepEqual(await stampCats('s_1'), [cat.id]);
  reply = await ask(viewer, { type: 'stamp-category-delete', id: cat.id }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');

  // 名前は10文字まで・同じ名前は作れない
  reply = await ask(host, { type: 'stamp-category-def-add', label: '1234567890' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'stamp-category-recorded');
  reply = await ask(host, { type: 'stamp-category-def-add', label: '12345678901' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');
  reply = await ask(host, { type: 'stamp-category-def-add', label: 'ねこ' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');

  // リスナーが1回で付け外しできるのは100件まで
  const many = Array.from({ length: 101 }, (_, i) => `/stamps/s_${i}.png`);
  reply = await ask(viewer, { type: 'stamp-category-add', urls: many, category: cat.id }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');

  // 移動は1つの操作。リスナーは自分の直近の操作なら戻せる
  reply = await ask(viewer, { type: 'stamp-category-move', urls: ['/stamps/s_1.png'], from: cat.id, to: 'joy' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'stamp-category-recorded');
  assert.deepEqual(await stampCats('s_1'), ['joy']);
  reply = await ask(viewer, { type: 'stamp-category-undo', id: reply.id }, ['error', 'stamp-category-undone']);
  assert.equal(reply.type, 'stamp-category-undone');
  await until(async () => (await stampCats('s_1')).join() === cat.id);

  // 配信者がした操作は、リスナーは戻せない。「この時点まで」もリスナーは使えない
  const hostAdd = await ask(host, { type: 'stamp-category-add', urls: ['/stamps/s_3.png'], category: 'fun' }, ['error', 'stamp-category-recorded']);
  reply = await ask(viewer, { type: 'stamp-category-undo', id: hostAdd.id }, ['error', 'stamp-category-undone']);
  assert.equal(reply.type, 'error');

  // 名前を変えられるのは配信者だけ
  reply = await ask(viewer, { type: 'stamp-category-rename', id: cat.id, label: 'いぬ' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');
  const renamed = await ask(host, { type: 'stamp-category-rename', id: cat.id, label: 'いぬ' }, ['error', 'stamp-category-recorded']);
  assert.equal(renamed.type, 'stamp-category-recorded');
  assert.equal((await categories()).find(c => c.id === cat.id).label, 'いぬ');

  // 消すと入っていたスタンプからも外れる。元に戻すと、同じ位置にスタンプごと戻る
  const before = (await categories()).map(c => c.id);
  const deleted = await ask(host, { type: 'stamp-category-delete', id: cat.id }, ['error', 'stamp-category-recorded']);
  assert.equal(deleted.type, 'stamp-category-recorded');
  assert.deepEqual(await stampCats('s_2'), []);
  reply = await ask(host, { type: 'stamp-category-undo', id: deleted.id }, ['error', 'stamp-category-undone']);
  assert.equal(reply.type, 'stamp-category-undone');
  await until(async () => (await categories()).map(c => c.id).join() === before.join());
  assert.deepEqual(await stampCats('s_2'), [cat.id]);

  // 履歴は配信者だけ見られる。新しい順で、IPそのものは入らない
  const history = await ask(host, { type: 'stamp-category-history' }, ['stamp-category-history']);
  assert.equal(history.entries[0].type, 'delete');
  assert.equal(history.entries[0].undone, true);
  assert.equal(JSON.stringify(history.entries).includes('127.0.0.1'), false);
  const viewerBefore = viewer.messages.length;
  viewer.socket.send(JSON.stringify({ type: 'stamp-category-history' }));
  await new Promise(r => setTimeout(r, 200));
  assert.equal(viewer.messages.slice(viewerBefore).some(x => x.type === 'stamp-category-history'), false);

  // この時点まで戻す：名前の変更と、それより新しい操作がまとめて戻る
  reply = await ask(host, { type: 'stamp-category-undo', id: renamed.id, until: true }, ['error', 'stamp-category-undone']);
  assert.equal(reply.type, 'stamp-category-undone');
  await until(async () => (await categories()).find(c => c.id === cat.id)?.label === 'ねこ');
  assert.deepEqual(await stampCats('s_2'), [cat.id], '取り消し済みの削除は、もう一度は戻さない');

  // 作成と削除を許可：消せる。リスナーは1分に3個まで
  assert.equal((await saveAll({ listenerCategoryPermission: 'both' })).status, 200);
  await until(() => viewer.messages.filter(x => x.type === 'stamp-config').at(-1).config.listenerCategoryPermission === 'both');
  reply = await ask(viewer, { type: 'stamp-category-delete', id: cat.id }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'stamp-category-recorded');
  for (const label of ['a', 'b']) {
    reply = await ask(viewer, { type: 'stamp-category-def-add', label }, ['error', 'stamp-category-recorded']);
    assert.equal(reply.type, 'stamp-category-recorded');
  }
  reply = await ask(viewer, { type: 'stamp-category-def-add', label: 'c' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error', '1分に3個まで');

  // 30個まで（配信者も）
  let count = (await categories()).length;
  while (count < 30) {
    reply = await ask(host, { type: 'stamp-category-def-add', label: `x${count}` }, ['error', 'stamp-category-recorded']);
    assert.equal(reply.type, 'stamp-category-recorded');
    count += 1;
  }
  reply = await ask(host, { type: 'stamp-category-def-add', label: 'over' }, ['error', 'stamp-category-recorded']);
  assert.equal(reply.type, 'error');

  // 履歴はファイルに残る（再起動しても戻せる）
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'stamp-category-history.json'), 'utf8'));
  assert.ok(saved.entries.length > 5 && saved.entries.length <= 100);
});

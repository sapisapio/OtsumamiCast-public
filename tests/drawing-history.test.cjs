const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { DrawingHistory } = require('../server/drawing-history');
const { DrawingRoom } = require('../server/drawing-room');

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-drawing-history-'));
  let host = true;
  const ws = { readyState:1, _socket:{ remoteAddress:'127.0.0.1' } };
  const manager = { clients:new Map([[ws, { role:'viewer' }]]), hasHost:() => host, normalizeAddress:x => x, sendTo() {} };
  const room = new DrawingRoom(manager);
  let time = 1700000000000;
  const history = new DrawingHistory(room, path.join(root, 'drawing-history'), { now:() => time++, ...options });
  t.after(async () => { room.close(); await history.close(); await fs.rm(root, { recursive:true, force:true }); });
  const mark = (color = '#ef4444') => room.handle(ws, {
    action:'stroke', epoch:room.epoch, stroke:{ tool:'pen', color, width:20, points:[[20, 20]] }
  });
  room.setAllowed(true);
  room.handle(ws, { action:'watch', watch:true });
  return { root, room, ws, history, mark, end() { host = false; room.refresh(); } };
}

test('共有の絵は同じ見た目なら重複せず、全消去と配信終了の直前も取っておく', async t => {
  const f = await fixture(t);
  assert.equal((await f.history.capture()).status, 'blank');
  f.mark();
  assert.equal((await f.history.capture()).status, 'saved');
  f.mark();
  assert.equal((await f.history.capture()).status, 'duplicate');
  f.mark('#22c55e');
  f.room.clear();
  f.mark('#3b82f6');
  f.end();
  await f.history.pending;
  assert.equal(f.room.version, 0);
  const images = await f.history.list('shared');
  assert.equal(images.length, 3);
  const readPixel = async id => {
    const { png } = await f.history.preview('shared', id);
    const pixels = await sharp(Buffer.from(png, 'base64')).extract({ left:20, top:20, width:1, height:1 }).raw().toBuffer();
    return [...pixels];
  };
  assert.deepEqual(await readPixel(images[0].id), [59, 130, 246, 255]);
  assert.deepEqual(await readPixel(images[1].id), [34, 197, 94, 255]);
  assert.deepEqual(await readPixel(images[2].id), [239, 68, 68, 255]);
});

test('定期保存は共有の絵の変化を残し、上限からあふれても正式に保存したPNGは残る', async t => {
  const f = await fixture(t, { interval:25, limit:2 });
  assert.equal((await f.history.list('shared')).length, 0);
  f.mark();
  await new Promise((resolve,reject) => {
    const timeout = setTimeout(() => reject(Error('定期保存が発生しませんでした')), 2000);
    f.history.once('changed', () => { clearTimeout(timeout); resolve(); });
  });
  const [first] = await f.history.list('shared');
  const saved = await f.history.save(first.id);
  f.mark('#22c55e');
  await f.history.capture();
  f.mark('#3b82f6');
  await f.history.capture();
  assert.equal((await f.history.list('shared')).length, 2);
  assert.equal(path.dirname(saved), path.join(f.root, 'drawings'));
  assert.ok((await fs.stat(saved)).size > 100);
  await assert.rejects(f.history.preview('shared', first.id), { code:'ENOENT' });
});

test('送信済みの個人スタンプは再起動後も読み込め、共有の絵とは別に保持する', async t => {
  const f = await fixture(t);
  const raw = Buffer.alloc(16 * 16 * 4);
  raw.set([239, 68, 68, 255], 0);
  const png = await sharp(raw, { raw:{ width:16, height:16, channels:4 } }).png().toBuffer();
  f.room.setStampsAllowed(true);
  await f.room.handle(f.ws, { action:'stamp', image:'data:image/png;base64,' + png.toString('base64') });
  await f.history.close();
  const reopened = new DrawingHistory(f.room, f.history.directory);
  t.after(() => reopened.close());
  assert.equal((await reopened.list('shared')).length, 0);
  const [stamp] = await reopened.list('stamps');
  const preview = await reopened.preview('stamps', stamp.id);
  assert.equal((await sharp(Buffer.from(preview.png, 'base64')).metadata()).width, 16);
  await assert.rejects(reopened.preview('shared', stamp.id), { code:'ENOENT' });
  await assert.rejects(reopened.preview('stamps', '不正なID'));
});

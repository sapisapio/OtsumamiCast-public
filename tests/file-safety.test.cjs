// 保存・ファイルまわりの守り（画像の中身の確かめ、おひねりの知らせの件数と IP）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const imageStore = require('../server/image-store');
const OhinerimakiConfig = require('../server/ohinerimaki-config');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a4649460001', 'hex');
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00', 'latin1');
const WEBP = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1');
const dataUrl = (mime, buffer) => `data:${mime};base64,${buffer.toString('base64')}`;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ots-file-safety-'));
}

test('画像は中身で形式を見分け、画像でないものは保存しない', async () => {
  const dir = tempDir();
  try {
    for (const [mime, buffer, ext] of [['image/png', PNG, '.png'], ['image/jpeg', JPEG, '.jpg'], ['image/gif', GIF, '.gif'], ['image/webp', WEBP, '.webp']]) {
      const name = await imageStore.saveImageDataUrl({ dataUrl: dataUrl(mime, buffer), imageDir: dir, baseName: 'photo', maxBytes: 1024 });
      assert.equal(name, 'photo' + ext);
    }
    // 中身が HTML なのに PNG を名乗る
    await assert.rejects(imageStore.saveImageDataUrl({ dataUrl: dataUrl('image/png', Buffer.from('<html><script>alert(1)</script></html>')), imageDir: dir, baseName: 'bad' }), /中身/);
    // 中身は GIF なのに PNG を名乗る（拡張子の付け間違い）は、中身に合わせる
    assert.equal(await imageStore.saveImageDataUrl({ dataUrl: dataUrl('image/png', GIF), imageDir: dir, baseName: 'misnamed' }), 'misnamed.gif');
    // 対応していない形式（以前は .png として残していた）
    await assert.rejects(imageStore.saveImageDataUrl({ dataUrl: dataUrl('image/bmp', Buffer.from('BM' + 'x'.repeat(20))), imageDir: dir, baseName: 'bad' }), /PNG・JPEG/);
    // 大きすぎるものは、全部を読み解く前に断る
    await assert.rejects(imageStore.saveImageDataUrl({ dataUrl: dataUrl('image/png', Buffer.concat([PNG, Buffer.alloc(4096)])), imageDir: dir, baseName: 'big', maxBytes: 1024 }), /上限/);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('bad') || f.startsWith('big')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('おひねりの知らせは500件まで、30日を過ぎたものは IP を消す', async () => {
  const dir = tempDir();
  try {
    const now = Date.now();
    const old = now - 31 * 24 * 60 * 60 * 1000;
    const list = [];
    for (let i = 0; i < 600; i += 1) {
      list.push({ id: 'n' + i, name: 'a', icon: 'gift', amount: null, ip: '192.0.2.' + (i % 200), timestamp: i < 550 ? old : now });
    }
    const notificationsPath = path.join(dir, 'ohinerimaki-notifications.json');
    fs.writeFileSync(notificationsPath, JSON.stringify(list));
    const config = new OhinerimakiConfig(path.join(dir, 'ohinerimaki-config.json'), notificationsPath);
    await config.initialize();
    const loaded = config.getNotifications();
    assert.equal(loaded.length, 500);
    assert.equal(loaded[0].id, 'n100');
    assert.equal(loaded.filter((n) => 'ip' in n).length, 50);
    assert.equal(loaded[0].name, 'a');
    // ファイルにも同じ形で書き直している
    const saved = JSON.parse(fs.readFileSync(notificationsPath, 'utf8'));
    assert.equal(saved.length, 500);
    assert.equal(saved.filter((n) => 'ip' in n).length, 50);

    await config.addNotification({ id: 'new', name: 'b', icon: 'gift', amount: null, ip: '198.51.100.1', timestamp: now });
    const after = config.getNotifications();
    assert.equal(after.length, 500);
    assert.equal(after.at(-1).ip, '198.51.100.1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IP の付いていない知らせや形の変わったものはそのまま', () => {
  const { tidyNotifications } = OhinerimakiConfig;
  const items = [{ id: 'a', timestamp: 0 }, null, 'x', { id: 'b', ip: '192.0.2.1', timestamp: 'bad' }];
  const result = tidyNotifications(items, Date.now());
  assert.deepEqual(result.list, [{ id: 'a', timestamp: 0 }, null, 'x', { id: 'b', timestamp: 'bad' }]);
  assert.equal(result.changed, true);
  assert.equal(tidyNotifications([{ id: 'c', timestamp: 0 }]).changed, false);
});

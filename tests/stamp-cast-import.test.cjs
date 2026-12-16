const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const StampConfig = require('../server/stamp-config');
const StampManager = require('../server/stamp-manager');
const StampHandler = require('../server/stamp-handler');
const { readStampCastBackup, importStampCastBackup } = require('../server/stamp-cast-import');

function bmpPixel() {
  const file = Buffer.alloc(58);
  file.write('BM');
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(1, 18);
  file.writeInt32LE(1, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file[56] = 255;
  return file;
}

test('すたんぷきゃすとのバックアップをタグ名・画像の紐づけを保って取り込む', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-stamp-cast-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const room = path.join(dir, 'room');
  const longTag = '文字数が7文字より長い元のタグ';
  for (const folder of ['肯定', longTag, '_notags']) await fs.mkdir(path.join(room, folder), { recursive: true });
  const png = await sharp({ create: { width: 6, height: 6, channels: 3, background: '#377' } }).png().toBuffer();
  for (const folder of ['肯定', longTag]) await fs.writeFile(path.join(room, folder, '100.png'), png);
  await fs.writeFile(path.join(room, '_notags', '101.bmp'), bmpPixel());
  const json = path.join(room, 'stamps.json');
  await fs.writeFile(json, JSON.stringify({ stamps: [
    { id: 100, room_id: 4, tags: [{ text: '肯定' }, { text: longTag }] },
    { id: 101, room_id: null, tags: [] },
    { id: 102, room_id: 4, tags: [{ text: '欠けた画像' }] }
  ] }));
  const stampConfig = new StampConfig(path.join(dir, 'config.json'));
  stampConfig.config.maxStampCount = 1;
  stampConfig.config.categories = [{ id: 'same', label: '肯定' },
    ...Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, label: `分類${i}` }))];
  const stampManager = new StampManager(path.join(dir, 'list.json'), stampConfig);
  const stampHandler = new StampHandler(path.join(dir, 'stamps'));
  await stampHandler.initialize();
  const target = { stampConfig, stampManager, stampHandler };
  const backup = await readStampCastBackup(room);
  assert.deepEqual(await importStampCastBackup(backup, target),
    { total: 3, added: 2, skipped: 0, failed: 1, tagsAdded: 1 });
  assert.equal(stampConfig.config.maxStampCount, 1);
  const category = stampConfig.getCategories().find(c => c.label === longTag);
  const [bmp, tagged] = stampManager.getStamps();
  assert.deepEqual(tagged.category, ['same', category.id]);
  assert.deepEqual(bmp.category, []);
  assert.ok(stampManager.getStamps().every(stamp => !('stampCastKey' in stamp)));
  assert.deepEqual(await fs.readFile(path.join(room, longTag, '100.png')), png);
  for (const stamp of [bmp, tagged]) {
    await fs.access(path.join(stampHandler.thumbDir, path.basename(stamp.staticThumbUrl)));
  }
  const { data } = await sharp(path.join(stampHandler.stampDir, path.basename(bmp.url))).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data], [255, 0, 0]);
  const reopened = new StampManager(stampManager.stampListPath, stampConfig);
  await reopened.load();
  assert.deepEqual(await importStampCastBackup(backup, { ...target, stampManager: reopened }),
    { total: 3, added: 0, skipped: 2, failed: 1, tagsAdded: 0 });
});

test('形式の異なる設定ファイルをすたんぷきゃすとのバックアップとして扱わない', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-stamp-cast-wrong-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'stamps.json'), '{"stamps":[{"id":"s_1","url":"/stamps/a.png"}]}');
  await assert.rejects(readStampCastBackup(dir), /スタンプIDまたはタグ情報/);
});

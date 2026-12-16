// すたんぷきゃすとのバックアップは、タグごとに同じ画像を複製している。
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');

const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_BACKUP_STAMPS = 10000;
const MAX_PIXELS = 16 * 1024 * 1024;
const BATCH_SIZE = 50;
const IMAGE_FORMATS = new Map([
  ['png', 'png'], ['jpeg', 'jpg'], ['gif', 'gif'], ['webp', 'webp']
]);
const FILE_NAME = /^(\d+)\.(png|jpe?g|gif|webp|bmp)$/i;

async function readRegularFile(file, root, limit) {
  const stat = await fs.lstat(file);
  const relative = path.relative(root, await fs.realpath(file));
  if (!stat.isFile() || !relative || relative === '..' || relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative) || stat.size < 1 || stat.size > limit) {
    throw Error('ファイルの種類またはサイズが対応範囲外です');
  }
  const handle = await fs.open(file, 'r');
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) {
      throw Error('読み取り中にファイルが変更されました');
    }
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw Error('ファイルの読み取りが途中で終わりました');
      offset += bytesRead;
    }
    return data;
  } finally {
    await handle.close();
  }
}

async function readStampCastBackup(directory) {
  const root = await fs.realpath(directory);
  let data;
  try {
    const bytes = await readRegularFile(path.join(root, 'stamps.json'), root, MAX_JSON_BYTES);
    data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Error('すたんぷきゃすとの stamps.json がある room フォルダを選んでください');
  }
  if (!Array.isArray(data?.stamps) || !data.stamps.length || data.stamps.length > MAX_BACKUP_STAMPS) {
    throw Error('対応するすたんぷきゃすとのバックアップが見つかりません');
  }

  const records = new Map();
  for (const stamp of data.stamps) {
    if (!Number.isSafeInteger(stamp?.id) || stamp.id < 1 ||
        !(stamp.room_id === null || Number.isSafeInteger(stamp.room_id)) ||
        !Array.isArray(stamp.tags) || records.has(String(stamp.id))) {
      throw Error('バックアップ内のスタンプIDまたはタグ情報が不正です');
    }
    const tags = stamp.tags.map(tag => tag?.text);
    if (tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 80 || /[\x00-\x1f\x7f]/.test(tag))) {
      throw Error('バックアップ内に読み取れないタグ名があります');
    }
    records.set(String(stamp.id), {
      key: `${stamp.room_id ?? 'global'}:${stamp.id}`,
      tags: [...new Set(tags)],
      files: []
    });
  }

  const children = await fs.readdir(root, { withFileTypes: true });
  function collect(entries, directoryPath) {
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const id = FILE_NAME.exec(entry.name)?.[1];
      if (id && records.has(id)) records.get(id).files.push(path.join(directoryPath, entry.name));
    }
  }
  collect(children, root);
  for (const folder of children) {
    if (!folder.isDirectory()) continue;
    const directoryPath = path.join(root, folder.name);
    if (await fs.realpath(directoryPath) !== directoryPath) continue;
    collect(await fs.readdir(directoryPath, { withFileTypes: true }), directoryPath);
  }
  if (![...records.values()].some(record => record.files.length)) {
    throw Error('バックアップ内に登録できる画像が見つかりません');
  }
  return { root, records: [...records.values()] };
}

async function convertBmp(data) {
  const bad = () => Error('対応していないBMP形式です');
  if (data.length < 54 || data.toString('ascii', 0, 2) !== 'BM') throw bad();
  const offset = data.readUInt32LE(10);
  const header = data.readUInt32LE(14);
  const width = data.readInt32LE(18);
  const signedHeight = data.readInt32LE(22);
  const height = Math.abs(signedHeight);
  const bits = data.readUInt16LE(28);
  if (header < 40 || offset < 14 + header || width <= 0 || height <= 0 || width * height > MAX_PIXELS ||
      data.readUInt16LE(26) !== 1 || data.readUInt32LE(30) !== 0 || ![1, 4, 8, 24, 32].includes(bits)) throw bad();
  const rowSize = Math.ceil(width * bits / 32) * 4;
  const paletteStart = 14 + header;
  const paletteEntries = bits <= 8 ? Math.min(data.readUInt32LE(46) || 2 ** bits, 2 ** bits) : 0;
  if (offset + rowSize * height > data.length || paletteStart + paletteEntries * 4 > offset) throw bad();
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const row = offset + (signedHeight < 0 ? y : height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      let pixel;
      if (bits >= 24) {
        pixel = row + x * (bits / 8);
      } else {
        const withinByte = x * bits % 8;
        const index = (data[row + Math.floor(x * bits / 8)] >> (8 - bits - withinByte)) & (2 ** bits - 1);
        if (index >= paletteEntries) throw bad();
        pixel = paletteStart + index * 4;
      }
      const out = (y * width + x) * 3;
      rgb[out] = data[pixel + 2];
      rgb[out + 1] = data[pixel + 1];
      rgb[out + 2] = data[pixel];
    }
  }
  return sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function loadImage(record, root) {
  const [first, ...copies] = record.files;
  let bytes = await readRegularFile(first, root, MAX_IMAGE_BYTES);
  for (const copy of copies) {
    if (!bytes.equals(await readRegularFile(copy, root, MAX_IMAGE_BYTES))) {
      throw Error('同じIDの画像の内容が一致しません');
    }
  }
  if (path.extname(first).toLowerCase() === '.bmp') bytes = await convertBmp(bytes);
  const metadata = await sharp(bytes).metadata();
  const extension = IMAGE_FORMATS.get(metadata.format);
  const canvasPixels = metadata.width * (metadata.pageHeight || metadata.height);
  if (!extension || !canvasPixels || canvasPixels > MAX_PIXELS) throw Error('画像の形式または大きさが対応範囲外です');
  return { extension, base64: bytes.toString('base64') };
}

async function importStampCastBackup({ root, records }, { stampHandler, stampManager, stampConfig }, progress) {
  const known = stampManager.getImportedStampCastKeys();
  const result = { total: records.length, added: 0, skipped: 0, failed: 0, tagsAdded: 0 };
  const candidates = records.filter(record => {
    if (known.has(record.key)) result.skipped++;
    else if (!record.files.length) result.failed++;
    else return true;
    return false;
  });
  if (!candidates.length) return result;

  const batch = [];
  let lastProgress = 0;
  async function flush() {
    if (!batch.length) return;
    try {
      const labels = new Set(batch.flatMap(stamp => stamp.tags));
      const { ids, added } = await stampConfig.importStampCastCategories(labels);
      result.tagsAdded += added;
      await stampManager.addStampCastBatch(batch.map(({ tags, ...stamp }) => ({
        ...stamp, category: tags.map(label => ids.get(label))
      })));
      result.added += batch.length;
    } catch (error) {
      await Promise.allSettled(batch.map(stamp => stampHandler.cleanupStampArtifacts(
        stamp.id, path.join(stampHandler.stampDir, stamp.filename)
      )));
      throw error;
    } finally {
      batch.length = 0;
    }
  }
  let processed = result.skipped + result.failed;
  for (const record of candidates) {
    try {
      const { extension, base64 } = await loadImage(record, root);
      const stamp = await stampHandler.addStampFromBase64(`stamp.${extension}`, base64, MAX_IMAGE_BYTES);
      batch.push({ ...stamp, tags: record.tags, stampCastKey: record.key,
        contentHash: crypto.createHash('sha256').update(base64).digest('hex') });
    } catch (error) {
      result.failed++;
      console.warn('[すたんぷきゃすと取り込み]', record.key, error.message);
    }
    if (batch.length >= BATCH_SIZE) await flush();
    processed++;
    const now = Date.now();
    if (processed === result.total || now - lastProgress >= 250) {
      progress?.({ processed, total: result.total });
      lastProgress = now;
    }
  }
  await flush();
  return result;
}

module.exports = { readStampCastBackup, importStampCastBackup };

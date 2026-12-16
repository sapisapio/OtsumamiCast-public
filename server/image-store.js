const fs = require('fs').promises;
const path = require('path');
const { atomicWriteBuffer } = require('./json-store');

const MIME_EXT_MAP = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif'
};

function isImageDataUrl(value) {
  return typeof value === 'string' && value.startsWith('data:image/');
}

function parseDataUrl(dataUrl) {
  const match = /^data:(image\/\w+);base64,(.+)$/i.exec(dataUrl || '');
  if (!match) return null;
  return { mime: match[1].toLowerCase(), data: match[2] };
}

// 中身の先頭の数バイトで画像の形式を見分ける。分からなければ null
// （画像でないものを .png などとして残さない。拡張子を付け間違えたファイルは中身に合わせる）
function detectImageExt(buffer) {
  const b = buffer;
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return '.gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  return null;
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function saveImageDataUrl({ dataUrl, imageDir, baseName, maxBytes = null }) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) {
    throw new Error('画像データが不正です');
  }

  if (!MIME_EXT_MAP[parsed.mime]) {
    throw new Error('PNG・JPEG・WebP・GIF の画像を選んでください');
  }
  if (maxBytes && parsed.data.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    throw new Error('画像サイズが上限を超えています');
  }
  const buffer = Buffer.from(parsed.data, 'base64');
  if (maxBytes && buffer.length > maxBytes) {
    throw new Error('画像サイズが上限を超えています');
  }
  const ext = detectImageExt(buffer);
  if (!ext) {
    throw new Error('画像の中身が読み取れません。別の画像を選んでください');
  }

  await ensureDir(imageDir);
  const filename = `${baseName}${ext}`;
  const filePath = path.join(imageDir, filename);
  // ★ P1堅牢化: アトミック保存。途中で切れた壊れた画像が既存画像を置き換えない
  await atomicWriteBuffer(filePath, buffer);
  return filename;
}

async function maybeStoreImage({ value, imageDir, publicBasePath, baseName, maxBytes = null }) {
  if (!isImageDataUrl(value)) {
    return { value, updated: false };
  }

  const filename = await saveImageDataUrl({
    dataUrl: value,
    imageDir,
    baseName,
    maxBytes
  });

  const version = Date.now();
  const publicUrl = `${publicBasePath}/${filename}?v=${version}`;
  return { value: publicUrl, updated: true };
}

module.exports = {
  isImageDataUrl,
  parseDataUrl,
  detectImageExt,
  ensureDir,
  saveImageDataUrl,
  maybeStoreImage
};

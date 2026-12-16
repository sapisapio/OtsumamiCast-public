const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const StampHandler = require('../server/stamp-handler');

const solid = (r, g, b, format = 'png') =>
  sharp({ create: { width: 320, height: 200, channels: 4, background: { r, g, b, alpha: 1 } } })[format]().toBuffer();

async function animated(format) {
  const frames = await Promise.all([solid(255, 0, 0), solid(0, 255, 0), solid(0, 0, 255)]);
  return sharp(frames, { join: { animated: true } })[format]({ loop: 0 }).toBuffer();
}

function handler() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-stamp-images-'));
  return new StampHandler(dir, { thumbSize: 128 });
}

const dataUrl = (mime, buffer) => `data:${mime};base64,${buffer.toString('base64')}`;

test('still and animated images become stamps with thumbnails', async () => {
  const cases = [
    ['still.png', 'image/png', await solid(10, 20, 30), false],
    ['still.jpg', 'image/jpeg', await solid(200, 100, 50, 'jpeg'), false],
    ['moving.gif', 'image/gif', await animated('gif'), true],
    ['moving.webp', 'image/webp', await animated('webp'), true]
  ];
  for (const [name, mime, buffer, isAnimated] of cases) {
    const h = handler();
    await h.initialize();
    const info = await h.addStampFromBase64(name, dataUrl(mime, buffer));
    assert.ok(fs.existsSync(path.join(h.stampDir, info.filename)), `${name}: stamp file`);
    assert.ok(info.thumbUrl, `${name}: thumbnail url`);
    const thumbFile = path.join(h.thumbDir, path.basename(info.thumbUrl.split('?')[0]));
    assert.ok(fs.existsSync(thumbFile), `${name}: thumbnail file`);
    const meta = await sharp(thumbFile, { animated: true }).metadata();
    // アニメーションの height は全フレーム分なので、1フレームの高さで比べる
    const frameHeight = meta.pageHeight || meta.height;
    assert.ok(meta.width <= 128 && frameHeight <= 128, `${name}: thumbnail size ${meta.width}x${frameHeight}`);
    if (isAnimated) assert.ok((meta.pages || 1) > 1, `${name}: animated thumbnail keeps frames`);
  }
});

test('broken image data is rejected without crashing', async () => {
  const h = handler();
  await h.initialize();
  await assert.rejects(h.addStampFromBase64('broken.png', dataUrl('image/png', Buffer.from('not really a png'))));
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveDataPaths, checkWritable } = require('../config/data-paths');

test('data lives next to the exe (packaged) or in dev-data (npm start)', (t) => {
  const saved = process.env.OTS_DATA_ROOT;
  delete process.env.OTS_DATA_ROOT;
  t.after(() => { if (saved !== undefined) process.env.OTS_DATA_ROOT = saved; });
  const folder = path.join('D:', 'tools', 'おつまみキャスト');
  const packaged = resolveDataPaths({ isPackaged: true, getAppPath: () => 'x' }, path.join(folder, 'おつまみキャスト.exe'));
  assert.equal(packaged.root, folder);
  assert.equal(packaged.stamps, path.join(folder, 'stamps'));
  assert.equal(packaged.settings, path.join(folder, 'settings'));
  assert.equal(packaged.cache, path.join(folder, 'cache'));
  const dev = resolveDataPaths({ isPackaged: false, getAppPath: () => path.join('C:', 'repo') });
  assert.equal(dev.root, path.join('C:', 'repo', 'dev-data'));
});

test('a folder that cannot be written is reported instead of failing later', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-paths-'));
  const ok = resolveDataPaths({ isPackaged: true, getAppPath: () => '' }, path.join(dir, 'app.exe'));
  assert.equal(checkWritable(ok), null);
  assert.ok(fs.existsSync(ok.stamps) && fs.existsSync(ok.settings));
  // ファイルの下にはフォルダを作れない（書き込めない場所の代わり）
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, '');
  const bad = resolveDataPaths({ isPackaged: true, getAppPath: () => '' }, path.join(blocker, 'app.exe'));
  assert.ok(typeof checkWritable(bad) === 'string');
});

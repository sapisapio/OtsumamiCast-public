const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const { DATA_FOLDERS, beginMove, finishMove, oldFolder, recoverMove, removeStage } = require('./recovery');

function ensureSeparateRoots(source, target) {
  const a = fs.realpathSync(source);
  const b = fs.realpathSync(target);
  const within = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
  };
  if (within(a, b) || within(b, a)) {
    throw Error('移行元と移行先には、互いに重ならない別フォルダを選んでください。');
  }
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function manifest(target) {
  const rows = new Map();
  async function visit(file, relative) {
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      rows.set(relative, { directory: true });
      for (const name of fs.readdirSync(file)) await visit(path.join(file, name), path.join(relative, name));
    } else if (stat.isFile()) {
      rows.set(relative, { bytes: stat.size, digest: await digest(file) });
    } else {
      throw Error(`リンクなど、移せない項目があります。 ${file}`);
    }
  }
  await visit(target, '');
  return rows;
}

function assertSame(expected, actual, name) {
  if (expected.size !== actual.size || [...expected].some(([entry, left]) => {
    const right = actual.get(entry);
    return !right || left.directory !== right.directory || left.bytes !== right.bytes || left.digest !== right.digest;
  })) throw Error(`${name} のファイルが一致しません。元データを確認してください。`);
}

async function copyVerifiedPaths(source, target, inventory, onFile) {
  for (const [relative, properties] of inventory) {
    const from = path.join(source, relative);
    const to = path.join(target, relative);
    const stat = fs.lstatSync(from);
    if (properties.directory ? !stat.isDirectory() : !stat.isFile()) {
      throw Error(`コピー中に ${from} が変更されました。`);
    }
    if (properties.directory) fs.mkdirSync(to, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
      onFile();
    }
  }
}

async function installData({ sourceRoot, paths, plan, prepare, progress = () => {} }) {
  ensureSeparateRoots(sourceRoot, paths.root);
  for (const folder of DATA_FOLDERS) {
    if (fs.existsSync(paths[folder]) && !fs.lstatSync(paths[folder]).isDirectory()) {
      throw Error(`移行先の ${folder} が通常のフォルダではありません。`);
    }
  }
  const stage = fs.mkdtempSync(path.join(paths.root, '.引っ越し作業-'));
  const stagedPaths = Object.fromEntries(DATA_FOLDERS.map(folder => [folder, path.join(stage, folder)]));
  const sourceFiles = new Map();
  let backup = null;
  let pending = false;
  try {
    const items = plan(stagedPaths);
    let files = 0;
    progress('元のファイルを確認中');
    for (const [source] of items) {
      const inventory = await manifest(source);
      sourceFiles.set(source, inventory);
      files += [...inventory.values()].filter(entry => !entry.directory).length;
    }
    let copied = 0;
    for (const [source, target] of items) {
      await copyVerifiedPaths(source, target, sourceFiles.get(source), () => {
        copied++;
        if (copied === files || copied % 10 === 1) progress('コピー中', copied, files);
      });
    }
    progress('コピーしたファイルを照合中');
    for (const [source, target] of items) {
      const inventory = sourceFiles.get(source);
      assertSame(inventory, await manifest(target), path.basename(source));
      assertSame(inventory, await manifest(source), path.basename(source));
    }
    await prepare?.(stagedPaths);
    progress('移行先のフォルダを入れ替え中');
    // 記録を先に残し、強制終了しても次回起動で古い一式へ戻せるようにする。
    const hasPreviousData = DATA_FOLDERS.some(folder => fs.existsSync(paths[folder]) && fs.readdirSync(paths[folder]).length > 0);
    if (hasPreviousData) backup = fs.mkdtempSync(path.join(paths.root, '引っ越し前のバックアップ-'));
    for (const folder of DATA_FOLDERS) fs.mkdirSync(stagedPaths[folder], { recursive: true });
    beginMove(paths, stage, backup);
    pending = true;
    for (const folder of DATA_FOLDERS) {
      const target = paths[folder];
      if (fs.existsSync(target)) fs.renameSync(target, oldFolder(stage, backup, folder));
      fs.renameSync(stagedPaths[folder], target);
    }
    finishMove(paths);
    pending = false;
    return { backup, sourceFiles };
  } catch (error) {
    if (pending) {
      try { recoverMove(paths); pending = false; }
      catch (restoreError) {
        throw Error(`移行前のデータを戻せませんでした。確認する場所: ${backup ?? stage}\n${restoreError.message}`, { cause: error });
      }
    }
    throw error;
  } finally {
    if (!pending) {
      try { removeStage(stage); }
      catch (error) { console.warn('[Move] 作業フォルダを片付けられません:', error.message); }
    }
  }
}

async function trashVerifiedSource(sourceFiles, trashItem) {
  for (const [source, inventory] of sourceFiles) assertSame(inventory, await manifest(source), path.basename(source));
  for (const source of sourceFiles.keys()) await trashItem(source);
}

module.exports = { DATA_FOLDERS, ensureSeparateRoots, installData, trashVerifiedSource };

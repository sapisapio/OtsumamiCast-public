const fs = require('node:fs');
const path = require('node:path');

const DATA_FOLDERS = ['stamps', 'images', 'settings'];
const JOURNAL = '.otsumamicast-move.json';

function journalPath(paths) {
  return path.join(paths.root, JOURNAL);
}

function beginMove(paths, stage, backup) {
  const draft = path.join(stage, JOURNAL);
  const journal = {
    stage: path.basename(stage),
    backup: backup ? path.basename(backup) : null,
    existing: DATA_FOLDERS.filter(folder => fs.existsSync(paths[folder])),
  };
  fs.writeFileSync(draft, JSON.stringify(journal), { flag: 'wx', flush: true });
  if (fs.existsSync(journalPath(paths))) throw Error('前回の引っ越しが途中です。');
  fs.renameSync(draft, journalPath(paths));
}

function finishMove(paths) {
  fs.unlinkSync(journalPath(paths));
}

function oldFolder(stage, backup, folder) {
  return backup ? path.join(backup, folder) : path.join(stage, `旧-${folder}`);
}

function ordinaryDirectory(file) {
  try {
    if (!fs.lstatSync(file).isDirectory()) throw Error(`通常のフォルダではありません。 ${file}`);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function recoverMove(paths) {
  const file = journalPath(paths);
  if (!fs.existsSync(file)) return null;
  if (!fs.lstatSync(file).isFile()) throw Error('引っ越し記録を確認できません。');
  const journal = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!journal || typeof journal.stage !== 'string' || !/^\.引っ越し作業-[a-z0-9]{6}$/i.test(journal.stage)
    || (journal.backup !== null && (typeof journal.backup !== 'string' || !/^引っ越し前のバックアップ-[a-z0-9]{6}$/i.test(journal.backup)))
    || !Array.isArray(journal.existing) || journal.existing.some(folder => !DATA_FOLDERS.includes(folder))) {
    throw Error('引っ越し記録を確認できません。');
  }
  const stage = path.join(paths.root, journal.stage);
  const backup = journal.backup ? path.join(paths.root, journal.backup) : null;
  if (!ordinaryDirectory(stage) || (backup && !ordinaryDirectory(backup))) {
    throw Error('中断した引っ越しの作業フォルダが見つかりません。');
  }

  for (const folder of DATA_FOLDERS) {
    const active = paths[folder];
    const staged = path.join(stage, folder);
    const saved = oldFolder(stage, backup, folder);
    const hasActive = ordinaryDirectory(active);
    const hasStaged = ordinaryDirectory(staged);
    const hasSaved = ordinaryDirectory(saved);
    if (hasSaved) {
      if (hasActive) {
        if (hasStaged) fs.rmdirSync(active); // 起動前の書き込み確認が作った空フォルダ
        else fs.renameSync(active, staged);
      }
      fs.renameSync(saved, active);
    } else if (journal.existing.includes(folder)) {
      if (!hasActive || !hasStaged) throw Error(`移行前の ${folder} を確認できません。`);
    } else if (hasActive && !hasStaged) {
      fs.renameSync(active, staged);
    }
  }
  finishMove(paths);
  if (backup) {
    try { fs.rmdirSync(backup); }
    catch (error) { console.warn('[Move] 空のバックアップを片付けられません:', error.message); }
  }
  // 復旧を何度も中断してもやり直せるよう、作業フォルダは成功後に片付ける。
  try { removeStage(stage); }
  catch (error) { console.warn('[Move] 作業フォルダを片付けられません:', error.message); }
  return true;
}

function removeStage(file) {
  if (ordinaryDirectory(file)) {
    for (const name of fs.readdirSync(file)) {
      const item = path.join(file, name);
      if (fs.lstatSync(item).isDirectory()) removeStage(item);
      else fs.unlinkSync(item);
    }
    fs.rmdirSync(file);
  }
}

module.exports = { DATA_FOLDERS, beginMove, finishMove, oldFolder, recoverMove, removeStage };

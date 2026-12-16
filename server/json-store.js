/**
 * OtsumamiCast - 設定・状態JSONの安全な読み書きユーティリティ
 *
 * ★ P1堅牢化:
 *  - 保存は必ず temp → rename のアトミック書き込み。
 *    クラッシュ時に「途中まで書かれた壊れたJSON」が本ファイルを置き換えることを防ぐ。
 *  - 破損JSONは読み込み時に .corrupt-<時刻> へ退避（quarantine）。
 *    デフォルト設定で起動を継続しつつ、元データは復旧可能に残す。
 *    （従来は破損時にもメモリ上のデフォルトで保存を続け、次回起動で
 *      ユーザー設定が黙って消える経路があった）
 */

const fs = require('fs').promises;
const path = require('path');

// rename が一時的に失敗する（ウイルス対策ソフトのファイルスキャン等）環境に備えた再試行
const RENAME_RETRIES = 5;
const RENAME_DELAY_MS = 50;

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// プロセス内で同一パスへの書き込みを直列化するキュー（temp名の衝突と
// ライティング順序の逆転を防ぐ）。インスタンスをまたいでも効く。
const writeQueues = new Map();
function enqueueWrite(filePath, task) {
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.then(task, task); // 前の失敗でも次は実行
  writeQueues.set(filePath, next.catch(() => {}));
  return next;
}

let tempCounter = 0;
function makeTempPath(filePath) {
  tempCounter += 1;
  return `${filePath}.${process.pid}.${tempCounter.toString(36)}.tmp`;
}

/**
 * アトミック保存: 同一ディレクトリの temp ファイルに書いてから rename する。
 * temp 名に PID + 連番を含め、同一プロセス内の同時書き込みでも衝突しない。
 * @param {string} filePath - 保存先パス
 * @param {string} text - 保存内容（完成済みのテキスト）
 */
async function atomicWriteText(filePath, text) {
  return enqueueWrite(filePath, () => atomicWriteTextUnqueued(filePath, text));
}

async function atomicWriteTextUnqueued(filePath, text) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = makeTempPath(filePath);

  try {
    const handle = await fs.open(tempPath, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      // 可能なら fsync（耐久性）。非対応環境では失敗しても落ちない
      try { await handle.sync(); } catch (e) { /* ignore */ }
    } finally {
      await handle.close();
    }
  } catch (error) {
    try { await fs.unlink(tempPath); } catch (e) { /* 掃除失敗は無視 */ }
    throw error;
  }

  let lastError;
  for (let attempt = 0; attempt <= RENAME_RETRIES; attempt += 1) {
    try {
      // 既存ファイルは rename がそのまま置き換える（Windows でも Node は上書きできる）。
      // 先に消すと、消してから rename までの間に落ちたとき本体が無くなり、
      // 中身の入った temp も起動時の掃除で消えるため、消さずに置き換える。
      await fs.rename(tempPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      if (error.code === 'ENOENT') break; // temp が消えている＝別処理が完了した等。再試行しない
      await sleep(RENAME_DELAY_MS * (attempt + 1));
    }
  }
  try { await fs.unlink(tempPath); } catch (e) { /* 掃除失敗は無視 */ }
  throw lastError;
}

/**
 * 保存の順番待ち：前の保存が終わってから次を始める。
 * 前の保存が失敗していても次は実行する（失敗は前の呼び出し元に伝わり済み）。
 * `(prev || Promise.resolve()).then(...)` だと、一度失敗したあと
 * 以後の保存がすべて実行されずに失敗し続けるため、必ずこれを通す。
 * @param {Promise|undefined} previous - 前回の保存の Promise
 * @returns {Promise<void>} 前回の保存が成功・失敗どちらでも解決する
 */
function afterPrevious(previous) {
  return (previous || Promise.resolve()).catch(() => {});
}

/** JSON をアトミック保存 */
async function atomicWriteJson(filePath, value) {
  await atomicWriteText(filePath, JSON.stringify(value, null, 2));
}

/** バイナリ（Buffer）をアトミック保存 */
async function atomicWriteBuffer(filePath, buffer) {
  return enqueueWrite(filePath, async () => {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    const tempPath = makeTempPath(filePath);
    try {
      await fs.writeFile(tempPath, buffer);
      // 既存ファイルは rename で置き換える（先に消すと途中で落ちたときに失われる）
      await fs.rename(tempPath, filePath);
    } catch (error) {
      try { await fs.unlink(tempPath); } catch (e) { /* 掃除失敗は無視 */ }
      throw error;
    }
  });
}

/**
 * 破損JSONを .corrupt-<時刻> へ退避する。成功時は退避先パス、失敗時は null。
 */
async function quarantineCorruptFile(filePath, reason) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const quarantinePath = `${filePath}.corrupt-${stamp}`;
  try {
    await fs.rename(filePath, quarantinePath);
    console.error(`[JSON-STORE] 破損ファイルを退避しました: ${quarantinePath} (${reason})`);
    return quarantinePath;
  } catch (error) {
    console.error(`[JSON-STORE] 破損ファイルの退避に失敗: ${filePath}`, error);
    return null;
  }
}

/**
 * JSON を安全に読み込む。
 * @param {string} filePath
 * @param {Function|null} validate - loaded が妥当か判定する関数。false を返すと破損扱い
 * @returns {Promise<{found: boolean, data?: any, corrupt?: boolean, quarantined?: string|null}>}
 *   found=false  : ファイル無し（ENOENT）または破損退避済み。呼び出し側はデフォルト作成してよい
 *   corrupt=true : パース/妥当性検証に失敗（ファイルは退避済み）
 *   data         : 正常読み込み時のコンテンツ
 */
async function readJsonSafe(filePath, validate = null) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { found: false };
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const quarantined = await quarantineCorruptFile(filePath, `JSON parse error: ${error.message}`);
    return { found: false, corrupt: true, quarantined };
  }

  if (validate && !validate(parsed)) {
    const quarantined = await quarantineCorruptFile(filePath, 'validation failed');
    return { found: false, corrupt: true, quarantined };
  }

  return { found: true, data: parsed };
}

/**
 * ★ P2: json-store の残存一時ファイル掃除（起動時）。
 * atomicWrite の rename 失敗残骸（例: <name>.json.<pid>.<n>.tmp）が
 * userData に恒久残留していた（実測で 4 個）。json-store の temp 命名規約に
 * 一致し、かつ mtime が maxAgeMs より古いファイルのみ削除するため、
 * 書き込み中の現役 temp（同一プロセスはキュー直列化済み、他プロセスは
 * 単一インスタンスロックで存在しない）を誤削除しない。
 * @param {string} dir - 対象ディレクトリ（存在しなくてもエラーにしない）
 * @param {number} maxAgeMs - これより新しい temp は触らない（デフォルト 5 分）
 * @returns {Promise<{scanned: number, deleted: number}>}
 */
const TEMP_FILE_PATTERN = /\.[0-9]+\.[0-9a-z]+\.tmp$/i;
async function cleanupStaleTempFiles(dir, maxAgeMs = 5 * 60 * 1000) {
  const result = { scanned: 0, deleted: 0 };
  let entries;
  try {
    entries = await fs.readdir(dir);
  } catch (error) {
    return result; // ディレクトリ無しは正常系
  }
  const now = Date.now();
  for (const name of entries) {
    if (!TEMP_FILE_PATTERN.test(name)) continue;
    const fullPath = path.join(dir, name);
    try {
      const stat = await fs.stat(fullPath);
      if (!stat.isFile()) continue;
      result.scanned += 1;
      if (now - stat.mtimeMs < maxAgeMs) continue;
      await fs.unlink(fullPath);
      result.deleted += 1;
    } catch (error) {
      // 削除競合・権限エラーは無視して継続
    }
  }
  if (result.deleted) {
    console.log(`[JSON-STORE] 残存一時ファイルを ${result.deleted} 件削除しました: ${dir}`);
  }
  return result;
}

module.exports = {
  atomicWriteText,
  atomicWriteJson,
  atomicWriteBuffer,
  readJsonSafe,
  quarantineCorruptFile,
  afterPrevious,
  cleanupStaleTempFiles
};

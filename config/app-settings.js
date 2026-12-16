const fs = require('fs');
const path = require('path');

function validPort(value) {
  return /^\d+$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535;
}

// 短い間の連続変更はまとめる。読み出すときも保存待ちの内容を含める。
const pending = new Map();
let nextTemp = 0;

function readFromDisk(directory) {
  const target = path.join(directory, 'app-settings.json');
  let raw;
  try { raw = fs.readFileSync(target, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return { value: {} };
    throw error;
  }
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('設定はオブジェクトである必要があります');
    return { value };
  } catch (error) {
    return { value: {}, corrupt: raw };
  }
}

function readSettings(directory) {
  const entry = pending.get(directory);
  if (entry) return { ...entry.base, ...entry.patch };
  let value = {};
  try { value = readFromDisk(directory).value; }
  catch (error) { console.error('[Settings] 設定を読み込めませんでした:', error.message); }
  return { ...value };
}

function writeSettings(directory, patch) {
  // 読み込みの権限エラーなどは空の設定として上書きせず、呼び出し元へ返す。
  const loaded = readFromDisk(directory);
  const settings = { ...loaded.value, ...pending.get(directory)?.patch, ...patch };
  const text = JSON.stringify(settings, null, 2);
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, 'app-settings.json');
  if (loaded.corrupt !== undefined) {
    // 壊れた内容も復旧の手掛かりとして残す。退避できなければ保存しない。
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${target}.corrupt-${stamp}-${process.pid}-${++nextTemp}`;
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    console.error('[Settings] 壊れた設定を退避しました:', backup);
  }
  const temp = `${target}.${process.pid}.${(++nextTemp).toString(36)}.tmp`;
  try {
    const fd = fs.openSync(temp, 'wx');
    try {
      fs.writeFileSync(fd, text, 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    // 元ファイルを先に消さない。置き換えに失敗しても元の設定を残す。
    fs.renameSync(temp, target);
  } finally {
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') console.warn('[Settings] 一時ファイルを消せません:', error.message); }
  }
  const entry = pending.get(directory);
  if (entry) clearTimeout(entry.timer);
  pending.delete(directory);
  return settings;
}

function scheduleSettings(directory, patch, onError = console.error) {
  // 連続変更の間はメモリ上の値を返す。実際の保存時はwriteSettingsがディスクを読み直す。
  const entry = pending.get(directory) || { base: readSettings(directory), patch: {} };
  entry.patch = { ...entry.patch, ...patch };
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    try { writeSettings(directory, {}); }
    catch (error) { onError(error); }
  }, 300);
  pending.set(directory, entry);
  return { ...entry.base, ...entry.patch };
}

/** 終了時は保存待ちをすべて書き出す。1件失敗しても残りの保存は試す。 */
function flushSettings() {
  const errors = [];
  for (const directory of [...pending.keys()]) {
    clearTimeout(pending.get(directory).timer);
    try { writeSettings(directory, {}); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, '設定を保存できませんでした');
}

function getPort() {
  return validPort(process.env.PORT) ? Number(process.env.PORT) : 7244;
}

/**
 * 配信者の画面（メイン画面・オーバーレイ・配信用の窓）を出す「自分用の入口」のポート。
 * このPCの中（127.0.0.1）からしか繋がらない。サーバーが待ち受けを始めたときに決まる。
 */
function getLocalPort() {
  return validPort(process.env.OTS_LOCAL_PORT) ? Number(process.env.OTS_LOCAL_PORT) : null;
}

/** 配信者の画面の住所。自分用の入口ができる前（サーバーだけを動かす開発時など）は表の入口 */
function getLocalOrigin() {
  const local = getLocalPort();
  return local ? `http://127.0.0.1:${local}` : getLegacyOrigin();
}

/** 以前の版が配信者の画面を出していた住所（表の入口と同じポート） */
function getLegacyOrigin() { return `http://localhost:${getPort()}`; }

/**
 * ★ M1対策 (2026-10-26): Host ヘッダのホスト名がループバックのリテラル
 * （localhost / 127.x / ::1）かどうかを判定する。
 * 「ソケットIPが127.0.0.1」+「Origin == http://<Host>」だけの検査は、
 * 攻撃者ドメインを 127.0.0.1 にリボーディングすると両方通過してしまう
 * （Host も Origin も攻撃者ドメインで揃うため）。Host が本物のローカル名で
 * ないリクエストはリモート扱いにすることで、リボーディングを Origin 不一致に
 * 倒す。ベン図: 通常アプリ (http://localhost:PORT) / 手動 127.0.0.1 / [::1] は
 * 従来どおりローカル扱いで無変更。
 * @param {string|string[]|undefined} hostHeader - req.headers.host（先頭のみ使用）
 * @returns {boolean} ループバックリテラルなら true
 */
function isLocalHostHeader(hostHeader) {
  const raw = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let hostname = raw.trim();
  const v6 = hostname.match(/^\[([^\]]+)\]/);
  if (v6) {
    hostname = v6[1];
  } else {
    const idx = hostname.lastIndexOf(':');
    // ポート除去（ IPv6 でコロン2つ以上の不正ヘッダは localhost と誤認される危険があるため
    // コロンがちょうど1つHostだけポートとして剥がす ）
    if (idx > 0 && hostname.indexOf(':') === idx && /^\d{0,5}$/.test(hostname.slice(idx + 1))) {
      hostname = hostname.slice(0, idx);
    }
  }
  hostname = hostname.toLowerCase().replace(/\.$/, '');
  if (hostname === 'localhost' || hostname === '::1') return true;
  return /^127\./.test(hostname) && /^127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(hostname);
}

module.exports = { validPort, readSettings, writeSettings, scheduleSettings, flushSettings, getPort, getLocalPort, getLocalOrigin, getLegacyOrigin, isLocalHostHeader };

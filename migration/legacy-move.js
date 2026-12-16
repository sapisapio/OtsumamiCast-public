/** 同梱の引っ越しツール。旧インストール版またはZIP版から配信データを移す。 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { DATA_FOLDERS, ensureSeparateRoots, installData, trashVerifiedSource } = require('./copy-data');

// インストール版が使っていたフォルダ（package.json の name）
const LEGACY_NAME = 'otsumamicast';
// 移す設定ファイル（インストール版ではフォルダの直下にあった）
const SETTING_FILES = [
  'app-settings.json',
  'stamp-list.json',
  'stamp-config.json',
  'profile-config.json',
  'ohinerimaki-config.json',
  'ohinerimaki-notifications.json',
  'vcast-config.json',
  'vcast-state.json',
  'vcast-secret.json',
  'upnp-state.json'
];
// 以前の版が localStorage に入れていた画面の設定（ipc/prefs-handlers.js と同じ）
const { PREF_KEYS, cleanPrefs } = require('../ipc/prefs-handlers');

function legacyDir(app) {
  return path.join(app.getPath('appData'), LEGACY_NAME);
}

function uninstallerPath() {
  const base = process.env.LOCALAPPDATA;
  if (!base) return null;
  const dir = path.join(base, 'Programs', LEGACY_NAME);
  try {
    const name = fs.readdirSync(dir).find((file) => /^Uninstall .*\.exe$/i.test(file));
    return name ? path.join(dir, name) : null;
  } catch {
    return null;
  }
}

/**
 * インストール版の残りかす（アンインストールでは消えないもの）を片付ける。
 *  - otsumamicast-updater：インストール版が取っておいたインストーラーの控え（150MB ほど）
 *  - Programs\otsumamicast：アンインストールのあとに残る空のフォルダ
 * インストール版がまだ入っている（アンインストーラーがある）間は、どちらにも触らない。
 * 引っ越しツールの片付けと、ZIP 版の起動時に呼ぶ（アンインストーラーはツールを閉じてから動くため、
 * 空のフォルダは次に起動したときに消える）。
 * @returns {string[]} 消したもの
 */
function cleanupLegacyLeftovers() {
  const base = process.env.LOCALAPPDATA;
  if (!base || uninstallerPath()) return [];
  const removed = [];
  const programs = path.join(base, 'Programs', LEGACY_NAME);
  const updater = path.join(base, `${LEGACY_NAME}-updater`);
  try {
    if (fs.existsSync(programs) && measure(programs).files === 0) {
      removeRecursive(programs);
      removed.push(programs);
    }
    if (fs.existsSync(updater)) {
      removeRecursive(updater);
      removed.push(updater);
    }
  } catch (error) {
    console.warn('[Move] インストール版の残りを片付けられませんでした:', error.message);
  }
  return removed;
}

/**
 * フォルダ（またはファイル）を丸ごとコピーする。
 * fs.cpSync は Node の版によっては、日本語を含むパスでエラーも出さずに落ちるため使わない
 */
function copyRecursive(source, target) {
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(source)) copyRecursive(path.join(source, name), path.join(target, name));
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
}

/** フォルダを丸ごと消す（同じ理由で fs.rmSync の recursive は使わない。ユーザー名が日本語のこともある） */
function removeRecursive(target) {
  if (!fs.existsSync(target)) return;
  if (fs.lstatSync(target).isDirectory()) {
    for (const name of fs.readdirSync(target)) removeRecursive(path.join(target, name));
    fs.rmdirSync(target);
  } else {
    fs.unlinkSync(target);
  }
}

/** フォルダの中のファイル数と合計の大きさ */
function measure(target) {
  let files = 0;
  let bytes = 0;
  const walk = (current) => {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() && !stat.isFile()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(current)) walk(path.join(current, name));
    } else {
      files += 1;
      bytes += stat.size;
    }
  };
  if (fs.existsSync(target)) walk(target);
  return { files, bytes };
}

/** 移すもの：[元の場所, 移す先] */
function plan(from, paths) {
  const items = [];
  for (const folder of ['stamps', 'images']) {
    const source = path.join(from, folder);
    if (fs.existsSync(source)) items.push([source, paths[folder]]);
  }
  for (const file of SETTING_FILES) {
    const source = path.join(from, file);
    if (fs.existsSync(source)) items.push([source, path.join(paths.settings, file)]);
  }
  return items;
}

/** インストール版のデータがあれば、その様子を返す */
function findLegacy(app) {
  const dir = legacyDir(app);
  if (!fs.existsSync(dir)) return null;
  const items = plan(dir, { stamps: '', images: '', settings: '' });
  if (!items.length) return null;
  let stampCount = 0;
  try {
    const list = JSON.parse(fs.readFileSync(path.join(dir, 'stamp-list.json'), 'utf8'));
    stampCount = Array.isArray(list?.stamps) ? list.stamps.length : 0;
  } catch { /* 一覧が無くても移せる */ }
  let total = 0;
  for (const [source] of items) total += measure(source).bytes;
  return { dir, stampCount, bytes: total, uninstaller: uninstallerPath() };
}

function zipPlan(from, paths) {
  return DATA_FOLDERS.flatMap(folder => {
    const source = path.join(from, folder);
    return fs.existsSync(source) ? [[source, paths[folder]]] : [];
  });
}

function findZip(from, paths) {
  ensureSeparateRoots(from, paths.root);
  const exe = path.join(from, 'おつまみキャスト.exe');
  if (!fs.existsSync(exe) || !fs.lstatSync(exe).isFile()) {
    throw Error('古いZIP版のおつまみキャスト.exeがあるフォルダを選んでください。');
  }
  const items = zipPlan(from, paths);
  const files = items.map(([source]) => measure(source));
  if (!files.some(item => item.files > 0)) throw Error('このフォルダには引っ越しできるデータがありません。');
  let stampCount = null;
  try {
    const list = JSON.parse(fs.readFileSync(path.join(from, 'settings', 'stamp-list.json'), 'utf8'));
    if (Array.isArray(list?.stamps)) stampCount = list.stamps.length;
  } catch { /* スタンプ一覧が読めない場合は件数を表示しない。 */ }
  return { dir: from, stampCount, bytes: files.reduce((sum, item) => sum + item.bytes, 0) };
}

/** exe の横に既存データがあるか。 */
function hasData(paths) {
  return DATA_FOLDERS.some(folder => fs.existsSync(paths[folder]) && fs.readdirSync(paths[folder]).length > 0);
}

/** そのポートで誰かが待ち受けているか（インストール版が起動したままかを見る） */
function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1500, () => { socket.destroy(); resolve(false); });
  });
}

/**
 * localStorage に残っている画面の設定を、別のおつまみキャスト（--read-legacy-prefs）に読ませる。
 * 自分で古いデータの領域を開くと、終わるまで古いフォルダを消せなくなるため、別に起動して読ませる。
 */
function readLegacyPrefs(app, dir, port) {
  return new Promise((resolve) => {
    const out = path.join(app.getPath('temp'), `otsumamicast-prefs-${process.pid}.json`);
    const args = [...(process.defaultApp ? [app.getAppPath()] : []), '--read-legacy-prefs', dir, String(port), out];
    const child = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill(), 20000);
    child.once('exit', () => {
      clearTimeout(timer);
      try {
        resolve(cleanPrefs(JSON.parse(fs.readFileSync(out, 'utf8'))));
      } catch {
        resolve({});
      } finally {
        fs.rmSync(out, { force: true });
      }
    });
  });
}

/** --read-legacy-prefs で起動されたとき：古いデータの領域で、以前の画面の住所の localStorage を読む */
function runPrefsReader(app, dir, port, out) {
  app.setPath('userData', dir);
  app.whenReady().then(async () => {
    const { BrowserWindow, session } = require('electron');
    let prefs = {};
    try {
      // 実際には通信しない（空のページを返す）。住所だけを以前と同じにして localStorage を読む
      session.defaultSession.protocol.handle('http', () =>
        new Response('<!doctype html><title>prefs</title>', { headers: { 'content-type': 'text/html' } }));
      const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
      await win.loadURL(`http://localhost:${port}/`);
      const raw = await win.webContents.executeJavaScript(
        `JSON.stringify(Object.fromEntries(${JSON.stringify(PREF_KEYS)}.map((k) => [k, localStorage.getItem(k)]).filter(([, v]) => v !== null)))`);
      prefs = JSON.parse(raw);
    } catch (error) {
      console.warn('[Move] 画面の設定を読めませんでした:', error.message);
    }
    fs.writeFileSync(out, JSON.stringify(prefs));
    app.exit(0);
  });
}

async function importLegacyPrefs(app, legacy, paths) {
  const settingsFile = path.join(paths.settings, 'app-settings.json');
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    if (!current || typeof current !== 'object' || Array.isArray(current)) return;
  } catch (error) {
    if (error.code !== 'ENOENT') return;
  }
  if (current.prefs && Object.keys(current.prefs).length) return;
  const port = Number(current.port) || 7244;
  const prefs = await readLegacyPrefs(app, legacy.dir, port);
  if (!Object.keys(prefs).length) return;
  fs.mkdirSync(paths.settings, { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify({ ...current, prefs }, null, 2));
}

async function copyAndVerify(app, source, paths, fromZip = false, progress) {
  return installData({
    sourceRoot: source.dir,
    paths,
    plan: stage => (fromZip ? zipPlan : plan)(source.dir, stage),
    prepare: fromZip ? null : stage => importLegacyPrefs(app, source, stage),
    progress,
  });
}

const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const verifyNote = '移行後は、スタンプの表示とタグを確認してください。一覧に出ないスタンプは「ホスト設定 → 一括操作 → スタンプフォルダを読み直す」で再登録できます。元のタグ情報が失われている場合、再登録したスタンプは未分類になります。確認が済むまで、元データは残しておいてください。';

function readPort(file) {
  try {
    const port = Number(JSON.parse(fs.readFileSync(file, 'utf8')).port);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 7244;
  } catch { return 7244; }
}

function openCopyProgress(BrowserWindow) {
  if (!BrowserWindow) return { update() {}, close() {} };
  const win = new BrowserWindow({
    title: 'おつまみキャスト 引っ越しツール',
    width: 420, height: 155, resizable: false, minimizable: false, closable: false,
    show: false, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const html = '<!doctype html><html lang="ja"><meta charset="utf-8"><style>body{font:14px system-ui;margin:22px}progress{width:100%;height:12px}</style><p id="status" role="status">引っ越しを準備中</p><progress id="progress" aria-label="引っ越しの進捗"></progress></html>';
  let latest = null;
  let ready = false;
  function draw() {
    if (!ready || !latest || win.isDestroyed()) return;
    const [label, done, total] = latest;
    const note = total ? label + '（' + done + ' / ' + total + '件）' : label;
    win.webContents.executeJavaScript(
      'document.getElementById("status").textContent=' + JSON.stringify(note) + ';' +
      (total ? 'document.getElementById("progress").value=' + done / total : 'document.getElementById("progress").removeAttribute("value")')
    ).catch(() => {});
  }
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).then(() => {
    if (win.isDestroyed()) return;
    ready = true;
    win.show();
    draw();
  }).catch(() => {});
  return {
    update(label, done, total) {
      latest = [label, done, total];
      draw();
    },
    close() { if (!win.isDestroyed()) win.destroy(); },
  };
}

async function runMoveTool(app, paths) {
  const { dialog, shell, BrowserWindow } = require('electron');
  const title = 'おつまみキャスト 引っ越しツール';
  const { response: kind } = await dialog.showMessageBox({
    type: 'question', title, buttons: ['インストール版を移行する', 'ZIP版から移行する', '閉じる'], defaultId: 0, cancelId: 2,
    message: '移行元を選んでください。',
  });
  if (kind === 2) return false;
  const fromZip = kind === 1;
  let source;
  if (fromZip) {
    const selected = await dialog.showOpenDialog({ title: '古いZIP版のフォルダを選ぶ', properties: ['openDirectory'] });
    if (selected.canceled || !selected.filePaths.length) return false;
    try { source = findZip(selected.filePaths[0], paths); }
    catch (error) {
      await dialog.showMessageBox({ type: 'warning', title, message: error.message });
      return false;
    }
  } else {
    source = findLegacy(app);
    if (!source) {
      await dialog.showMessageBox({ type: 'info', title, message: 'インストール版のデータは見つかりませんでした。', detail: legacyDir(app) });
      return false;
    }
  }

  const sourceSettings = fromZip ? path.join(source.dir, 'settings') : source.dir;
  const ports = [...new Set([path.join(sourceSettings, 'app-settings.json'), path.join(paths.settings, 'app-settings.json')].map(readPort))];
  const running = async () => (await Promise.all(ports.map(portInUse))).some(Boolean);
  while (await running()) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', title, buttons: ['閉じたので続ける', 'やめる'], defaultId: 0, cancelId: 1,
      message: '移行元と移行先のおつまみキャストを終了してください。',
    });
    if (response === 1) return false;
  }
  const replacing = hasData(paths);
  const { response } = await dialog.showMessageBox({
    type: replacing ? 'warning' : 'question', title,
    buttons: [replacing ? 'バックアップして置き換える' : 'コピーする', 'やめる'],
    defaultId: replacing ? 1 : 0, cancelId: 1,
    message: replacing ? '移行先にはすでにデータがあります。' : 'データをこのフォルダへコピーします。',
    detail: `移行元 ${source.dir}
移行先 ${paths.root}
スタンプ一覧 ${source.stampCount === null ? '件数を確認できません' : source.stampCount + '件'} ／ ${mb(source.bytes)}

${verifyNote}`,
  });
  if (response === 1) return false;

  let result;
  const progress = openCopyProgress(BrowserWindow);
  try {
    result = await copyAndVerify(app, source, paths, fromZip, progress.update);
  } catch (error) {
    progress.close();
    await dialog.showMessageBox({ type: 'error', title, message: '移せませんでした。元データは残しています。', detail: error.message });
    return false;
  } finally {
    progress.close();
  }
  const detail = result.backup ? `${verifyNote}

移行先の旧データのバックアップ ${result.backup}` : verifyNote;
  const { response: finish } = await dialog.showMessageBox({
    type: 'info', title, buttons: ['元データを残して起動', '閉じる', '元データの削除へ'], defaultId: 0, cancelId: 1,
    message: '引っ越しが終わりました。', detail,
  });
  if (finish !== 2) return finish === 0;

  const { response: deletion } = await dialog.showMessageBox({
    type: 'warning', title, buttons: ['元データを残す', '移行済みの元データをごみ箱へ'], defaultId: 0, cancelId: 0,
    message: '移行元のデータをごみ箱へ移しますか？',
    detail: `移行元 ${source.dir}
スタンプとタグが新しい版で確認できてから行ってください。アプリ本体は残ります。`,
  });
  if (deletion === 0) return true;
  try {
    if (await running()) throw Error('おつまみキャストを終了してから行ってください。');
    ensureSeparateRoots(source.dir, paths.root);
    await trashVerifiedSource(result.sourceFiles, file => shell.trashItem(file));
  } catch (error) {
    await dialog.showMessageBox({ type: 'warning', title, message: '元データをすべてごみ箱へ移せませんでした。', detail: error.message });
    return true;
  }
  if (!fromZip && source.uninstaller) {
    const { response: uninstall } = await dialog.showMessageBox({
      type: 'question', title, buttons: ['あとで', 'アンインストーラーを開く'], defaultId: 0, cancelId: 0,
      message: '旧インストール版もアンインストールしますか？',
    });
    if (uninstall === 1) {
      spawn(source.uninstaller, [], { detached: true, stdio: 'ignore' }).unref();
      return false;
    }
  }
  return true;
}

module.exports = { cleanupLegacyLeftovers, findLegacy, findZip, hasData, plan, zipPlan, measure, copyRecursive, copyAndVerify, runMoveTool, runPrefsReader, legacyDir, SETTING_FILES };

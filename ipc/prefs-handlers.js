/**
 * 画面の細かい設定（テーマ・スタンプの表示サイズなど）を app-settings.json の prefs に保存する。
 *
 * 以前はブラウザの localStorage に入れていたが、localStorage は「どのポートの画面で保存したか」に
 * 結び付くため、画面を出す入口（ポート）が変わると消えてしまう。ファイルに置けば、入口が変わっても
 * 残り、バックアップもしやすい。ブラウザで参加するリスナーは、これまでどおり localStorage を使う。
 */
const { ipcMain, BrowserWindow } = require('electron');
const settings = require('../config/app-settings');

// 保存してよい項目（これ以外は受け付けない）
const PREF_KEYS = [
  'theme',
  'hostTabOrder',
  'hostTabLayoutVersion',
  'otsumami-role',
  'otsumami-viewer-offset-sec',
  'otsumamiStampBaseSize',
  'otsumamiStampPreviewSize',
  'otsumamiStampScale',
  'otsumamiStaticThumbnailPreview',
  'otsumamiThumbnailHoverZoom',
  'listenerPollDraftOptions'
];
const MAX_LENGTH = 64;
function validPref(key,value) {
  if(typeof value!=='string')return false;
  if(key!=='hostTabOrder')return value.length<=MAX_LENGTH;
  if(value.length>512)return false;
  try{const order=JSON.parse(value);return Array.isArray(order)&&order.length<=32&&new Set(order).size===order.length&&order.every(n=>typeof n==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(n));}catch{return false;}
}

function cleanPrefs(value) {
  const prefs = {};
  if (!value || typeof value !== 'object') return prefs;
  for (const key of PREF_KEYS) {
    if (validPref(key,value[key])) prefs[key] = value[key];
  }
  return prefs;
}

function readPrefs(directory) {
  return cleanPrefs(settings.readSettings(directory).prefs);
}

/**
 * @param {string} directory app-settings.json のあるフォルダ
 * @param {(event: Electron.IpcMainEvent) => boolean} isAppSender アプリ自身の画面からの送信か
 */
function registerPrefsHandlers(directory, isAppSender) {
  // 画面の読み込み前（preload）に同期で一度だけ受け取る
  ipcMain.on('prefs-get-all', (event) => {
    event.returnValue = isAppSender(event) ? readPrefs(directory) : {};
  });
  ipcMain.on('prefs-set', (event, key, value) => {
    if (!isAppSender(event) || !PREF_KEYS.includes(key)) return;
    if (value !== null && !validPref(key,value)) return;
    const prefs = readPrefs(directory);
    if (value === null) delete prefs[key];
    else prefs[key] = value;
    settings.writeSettings(directory, { prefs });
  });
}

/**
 * 以前の版が localStorage に入れていた設定を、一度だけファイルへ移す。
 * 古い画面と同じ住所（origin）の空のページを裏で開き、そこから読み出す。
 * @param {string} directory app-settings.json のあるフォルダ
 * @param {string} origin 以前の画面の住所（例: http://localhost:7244）
 * @param {Electron.Session} [session] 以前のデータが入っているセッション（省略で既定）
 */
async function migrateLegacyPrefs(directory, origin, session) {
  if (settings.readSettings(directory).prefs) return false;
  let win;
  let found = {};
  try {
    win = new BrowserWindow({
      show: false,
      webPreferences: { session, sandbox: true, contextIsolation: true, javascript: true }
    });
    // サーバーに無いページ（404）を開く。アプリの画面のスクリプトは動かさずに、同じ住所の localStorage だけを読む
    await Promise.race([
      win.loadURL(`${origin}/__prefs-migration__`).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 5000))
    ]);
    const raw = await win.webContents.executeJavaScript(
      `JSON.stringify(Object.fromEntries(${JSON.stringify(PREF_KEYS)}.map((k) => [k, localStorage.getItem(k)]).filter(([, v]) => v !== null)))`
    );
    found = cleanPrefs(JSON.parse(raw));
  } catch (error) {
    console.warn('[Prefs] 以前の設定を読み出せませんでした:', error.message);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
  // 見つからなくても「移し終えた」印として空の prefs を書く（毎回探さない）
  settings.writeSettings(directory, { prefs: found });
  console.log(`[Prefs] 以前の設定を ${Object.keys(found).length} 件ファイルへ移しました`);
  return true;
}

module.exports = { PREF_KEYS, cleanPrefs, registerPrefsHandlers, migrateLegacyPrefs };

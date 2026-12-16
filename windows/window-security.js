/**
 * ★ M3対策 (2026-10-27): ウィンドウ境界の安全判定ヘルパー
 *
 * Electron のメインウィンドウ/動画ウィンドウはローカルサーバー由来のページ
 * (http://localhost:PORT/…) をロードするが、will-navigate / setWindowOpenHandler を
 * 無検査にすると、外部オリジンへの遷移や window.open で「preload API が付いた
 * 攻撃者ページ」が生まれたり、任意スキーム（file: / 独自プロトコル）の OS 起動に
 * 渡ったりする。IPC 側の sender 検証（ipc/handlers.js）と同じ根拠で判定するため、
 * 判定ロジックをここ一元化する。
 *
 * 許可範囲:
 *  - app ページ: ループバックリテラル origin（localhost / 127.0.0.1 / [::1]:PORT）配下、
 *    または起動リトライの file:// フォールバック（アプリ同梱 public 直下の *.html のみ）
 *  - 外部起動: http/https スキームのみ（preload.js の openExternal と同基準・同 TODO）
 */
const path = require('path');
const settings = require('../config/app-settings');

// アプリ同梱 public ディレクトリ（file:// フォールバックの許容範囲）
const PUBLIC_DIR_SLASHES = ('/' + path.join(__dirname, '..', 'public').replace(/\\/g, '/')).toLowerCase();

function localPagePrefixes() {
  // 配信者の画面は自分用の入口（127.0.0.1 の別ポート）から出す。表の入口は外から誰でも
  // 繋がるので、アプリの画面としては扱わない（自分用の入口がまだ無い開発時だけ表の入口）
  const port = settings.getLocalPort() || settings.getPort();
  return [
    settings.getLocalOrigin() + '/',
    `http://127.0.0.1:${port}/`,
    `http://localhost:${port}/`,
    `http://[::1]:${port}/`
  ];
}

/**
 * アプリ自身のページ URL か（ローカル origin または public 直下 file:// フォールバック）
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isAppPageUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  if (localPagePrefixes().some((prefix) => rawUrl.startsWith(prefix))) return true;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'file:') return false;
    // URL パーサがドットセグメント（../）を正規化してから比較する
    const fsPath = decodeURIComponent(u.pathname).toLowerCase();
    if (!fsPath.startsWith(PUBLIC_DIR_SLASHES)) return false;
    return /\.html?$/.test(path.posix.extname(fsPath));
  } catch (error) {
    return false;
  }
}

/**
 * OS の外部起動（shell.openExternal）に渡してよい URL か（http/https のみ）
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isSafeExternalUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (error) {
    return false;
  }
}

// 画面に許す権限。マイク（Vcast の口パク）・全画面（YouTube）・クリップボードへの書き込み
// （招待リンクのコピー）・音の出し先の選択だけ。カメラ・位置情報・通知などは使わないので断る
const ALLOWED_PERMISSIONS = new Set(['media', 'fullscreen', 'clipboard-sanitized-write', 'speaker-selection']);

/**
 * 画面からの権限の求めに応じてよいか
 * @param {string} permission
 * @param {{requestingUrl?: string, mediaTypes?: string[]}} details
 * @param {string} pageUrl 求めた画面の URL
 */
function permissionAllowed(permission, details = {}, pageUrl = '') {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false;
  // 全画面は YouTube の埋め込みからも来る。アプリの窓の中だけなので許す
  if (permission === 'fullscreen') return true;
  if (permission === 'media' && (details.mediaTypes || []).some((type) => type !== 'audio')) return false;
  return isAppPageUrl(details.requestingUrl || pageUrl);
}

/**
 * すべての窓に共通の守り。個々の窓の設定より先に効く最後の砦：
 * 別の窓を開かない（窓ごとに外部ブラウザへ逃がす処理があればそちらが優先）、
 * アプリの画面以外へ移らない、webview を埋め込ませない、必要な権限だけ許す。
 * @param {Electron.App} app
 * @param {Electron.Session} session 既定のセッション
 */
function installWindowGuards(app, session) {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!isAppPageUrl(url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed = permissionAllowed(permission, details, contents?.getURL?.() || '');
    if (!allowed) console.warn('[Security] 権限の求めを断りました:', permission);
    callback(allowed);
  });
}

module.exports = { isAppPageUrl, isSafeExternalUrl, localPagePrefixes, permissionAllowed, installWindowGuards };

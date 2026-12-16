const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('path');

let mainWindow = null;

const MAIN_FALLBACK = path.join(__dirname, '..', 'public', 'index.html');

const loadWithRetry = require('./load-window');
const { attachTextActions } = require('./text-actions');
const { getLocalOrigin } = require('../config/app-settings');
const { isAppPageUrl, isSafeExternalUrl } = require('./window-security');

/**
 * メインウィンドウを作成
 */
function createMainWindow() {
  Menu.setApplicationMenu(null);

  const iconPath = process.platform === 'win32'
    ? path.join(app.getAppPath(), 'public', 'icon.ico')
    : undefined;
  
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 800,
    frame: false, // ★ タイトルバーなし（Discord風）
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      // 最小化や裏に回ったときも、読み上げ・新着の取得・タイマーの音を遅らせない
      // （Electron は既定で、見えていない画面の処理をわざと遅くする）
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    },
    title: 'おつまみキャスト',
    backgroundColor: '#f0f0f0'
  });

  attachTextActions(mainWindow);
  loadWithRetry(mainWindow, getLocalOrigin(), MAIN_FALLBACK);

  // ★ M3対策 (2026-10-27): window.open は新ウィンドウを作らず外部ブラウザへ逃がすが、
  // 従来はスキーム無検査で shell.openExternal に渡していた（file: / 独自プロトコル
  // ハンドラの起動を許す）。preload.js の openExternal と同じ http/https のみに限定する。
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    } else {
      console.warn('[Security] 外部起動を拒否したスキーム:', url);
    }
    return { action: 'deny' };
  });

  // ★ M3対策 (2026-10-27): アプリ自身のページ以外への遷移を遮断する。
  // 無対策だと外部オリジンが preload API（openExternal / sendToOverlay 等）を
  // そのまま使える。アプリページ以外は preventDefault し、http/https なら
  // 外部ブラウザへ逃がす。（webContents.loadURL / loadFile による起動ロードは
  // will-navigate を発火しないため、起動リトライ・file:// フォールバックは無影響）
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAppPageUrl(url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) shell.openExternal(url);
    console.warn('[Security] メインウィンドウの外部遷移を遮断:', url);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  
  // DevToolsの自動表示は無効化
  
  return mainWindow;
}

/**
 * ウィンドウを最小化
 */
function minimizeWindow() {
  if (mainWindow) mainWindow.minimize();
}

/**
 * ウィンドウを最大化/復元
 */
function toggleMaximizeWindow() {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
}

/**
 * ウィンドウを閉じる
 */
function closeWindow() {
  if (mainWindow) mainWindow.close();
}

/**
 * メインウィンドウを取得
 */
function getMainWindow() {
  return mainWindow;
}

module.exports = {
  createMainWindow,
  minimizeWindow,
  toggleMaximizeWindow,
  closeWindow,
  getMainWindow
};

/**
 * レス欄の別窓。メイン画面のレス欄を「別窓で開く」と、ここに同じレス欄（res.html）を出す。
 * 別窓が開いている間は、読み上げ・ショートカットキー・配信向けの窓の知らせはこちらへ送る。
 * 閉じると、メイン画面のレス欄に戻る。
 */
const { BrowserWindow, screen, shell } = require('electron');
const path = require('path');
const loadWithRetry = require('./load-window');
const { attachTextActions } = require('./text-actions');
const { getLocalOrigin, readSettings, writeSettings } = require('../config/app-settings');
const { isAppPageUrl, isSafeExternalUrl } = require('./window-security');

let win = null;
let onClosed = () => {};
const settingsDir = () => process.env.OTS_USER_DATA;

function savedBounds() {
  const saved = readSettings(settingsDir()).resWindow;
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return { width: 520, height: 800 };
  // 画面の外に出てしまっていたら、位置は覚えずに大きさだけ使う
  const visible = screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x < a.x + a.width && saved.x + saved.width > a.x && saved.y < a.y + a.height && saved.y + 40 > a.y);
  return visible ? saved : { width: saved.width, height: saved.height };
}

function setPopped(popped) {
  const current = readSettings(settingsDir()).resViewer || {};
  writeSettings(settingsDir(), { resViewer: { ...current, popped } });
}

function open() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
    return win;
  }
  win = new BrowserWindow({
    ...savedBounds(),
    minWidth: 320,
    minHeight: 300,
    title: 'おつまみキャスト - レス',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      // 最小化や裏に回ったときも、読み上げ・新着の取得・タイマーの音を遅らせない
      // （Electron は既定で、見えていない画面の処理をわざと遅くする）
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  win.setMenuBarVisibility(false);
  setPopped(true);
  attachTextActions(win);
  loadWithRetry(win, `${getLocalOrigin()}/res.html`, null);

  // メイン画面と同じく、アプリ自身のページ以外へは行かせない（外のリンクはブラウザで開く）
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppPageUrl(url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) shell.openExternal(url);
  });

  let saveTimer = null;
  const remember = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win && !win.isDestroyed() && !win.isMinimized()) writeSettings(settingsDir(), { resWindow: win.getBounds() });
    }, 400);
  };
  win.on('move', remember);
  win.on('resize', remember);
  win.on('close', () => {
    clearTimeout(saveTimer);
    if (!win.isMinimized()) writeSettings(settingsDir(), { resWindow: win.getBounds() });
  });
  win.on('closed', () => {
    win = null;
    if (!quitting) {
      setPopped(false);
      onClosed();
    }
  });
  return win;
}

// アプリを終えるときは「別窓のまま」を覚えておき、次の起動でも別窓で開く
let quitting = false;
function closeForQuit() {
  quitting = true;
  if (win && !win.isDestroyed()) win.close();
}

function close() {
  if (win && !win.isDestroyed()) win.close();
}

function getWindow() {
  return win && !win.isDestroyed() ? win : null;
}

module.exports = {
  open,
  close,
  closeForQuit,
  getWindow,
  isOpen: () => !!getWindow(),
  setOnClosed: (callback) => { onClosed = callback; }
};

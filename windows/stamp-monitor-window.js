// スタンプ確認の別窓と、確認画面へ渡す受信履歴。
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const settings = require('../config/app-settings');
const { monitorState } = require('../server/monitor-state');
const { isAppPageUrl } = require('./window-security');

const history = monitorState.stamps;
let win = null;
let getMainWindow = () => null;
let size = 'normal';
const directory = () => process.env.OTS_USER_DATA;

function snapshot() {
  return { ...history.snapshot(), size, windowOpen: !!win, alwaysOnTop: !!win?.isAlwaysOnTop() };
}

function publish() {
  const state = snapshot();
  for (const target of [getMainWindow(), win]) {
    if (target && !target.isDestroyed()) target.webContents.send('stamp-monitor-changed', state);
  }
}

function record(payload) {
  if (monitorState.recordStamp(payload)) publish();
}

function savedLayout() {
  const saved = settings.readSettings(directory()).stampMonitorWindow || {};
  const width = Number.isFinite(saved.width) ? Math.max(320, Math.min(3840, saved.width)) : 620;
  const height = Number.isFinite(saved.height) ? Math.max(520, Math.min(2160, saved.height)) : 680;
  const visible = Number.isFinite(saved.x) && Number.isFinite(saved.y) && screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x < a.x + a.width && saved.x + width > a.x && saved.y < a.y + a.height && saved.y + 40 > a.y);
  return { width, height, ...(visible ? { x: saved.x, y: saved.y } : {}), alwaysOnTop: saved.alwaysOnTop === true };
}

function remember() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  try {
    settings.writeSettings(directory(), { stampMonitorWindow: { ...win.getBounds(), alwaysOnTop: win.isAlwaysOnTop() } });
  } catch (error) { console.error('[StampMonitor] 窓の配置を保存できません:', error); }
}

function open() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus(); return win;
  }
  win = new BrowserWindow({
    ...savedLayout(), minWidth: 320, minHeight: 520, title: 'おつまみキャスト - スタンプ確認', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload-stamp-monitor.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (!isAppPageUrl(url)) event.preventDefault(); });
  let timer;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(remember, 400); };
  win.on('move', schedule); win.on('resize', schedule);
  win.on('close', () => { clearTimeout(timer); remember(); });
  win.on('closed', () => { win = null; publish(); });
  win.loadURL(`${settings.getLocalOrigin()}/stamp-monitor.html`).catch((error) => console.error('[StampMonitor] 確認画面を開けません:', error));
  publish();
  return win;
}

function close() { if (win && !win.isDestroyed()) win.close(); }

function registerHandlers(mainWindow, isMain) {
  getMainWindow = mainWindow;
  const saved = settings.readSettings(directory()).stampMonitorSize;
  if (['compact', 'normal', 'large'].includes(saved)) size = saved;
  const isMonitor = (event) => event.sender === win?.webContents && event.senderFrame?.url === `${settings.getLocalOrigin()}/stamp-monitor.html`;
  ipcMain.handle('stamp-monitor-state', (event) => {
    if (!isMain(event) && !isMonitor(event)) throw new Error('許可されていない画面です');
    return snapshot();
  });
  ipcMain.handle('stamp-monitor-open', (event) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    open(); return true;
  });
  ipcMain.handle('stamp-monitor-size', (event, value) => {
    if (!isMain(event) || !['compact', 'normal', 'large'].includes(value)) throw new Error('表示の大きさを選んでください');
    settings.writeSettings(directory(), { stampMonitorSize: value });
    size = value; return size;
  });
  ipcMain.handle('stamp-monitor-top', (event, enabled) => {
    if (!isMonitor(event)) throw new Error('許可されていない画面です');
    win.setAlwaysOnTop(enabled === true); remember(); return win.isAlwaysOnTop();
  });
}

module.exports = { registerHandlers, record, open, close, getWindow: () => win, snapshot };

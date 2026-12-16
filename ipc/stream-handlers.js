const { ipcMain, globalShortcut } = require('electron');
const streamWindows = require('../windows/stream-windows');

// ショートカットキーで呼べる操作
const HOTKEY_ACTIONS = ['stream', 'stop', 'first', 'prev', 'next', 'last'];

/**
 * 配信向けの窓とショートカットキーの IPC を登録する
 * @param {(event) => boolean} isMain レス欄のある画面（メイン画面かレス欄の別窓）からの呼び出しか
 * @param {() => Electron.BrowserWindow|null} getMainWindow 知らせを送る画面（レス欄の別窓が開いていればそちら）
 */
function registerStreamHandlers(isMain, getMainWindow) {
  const toMain = (channel, payload) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const guard = (handler) => (event, ...args) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    return handler(...args);
  };

  streamWindows.setOnClosed((kind) => toMain('stream-closed', kind));

  ipcMain.handle('stream-toggle', guard((kind, open) => {
    if (open === true) streamWindows.open(kind);
    else if (open === false) streamWindows.close(kind);
    else streamWindows.toggle(kind);
    return streamWindows.openKinds();
  }));
  ipcMain.handle('stream-open-kinds', guard(() => streamWindows.openKinds()));
  ipcMain.on('stream-send', (event, kind, payload) => {
    if (isMain(event)) streamWindows.send(kind, payload);
  });

  // 配信向けの窓がクリックされたら、その窓の操作窓を出す（送り主が配信向けの窓のときだけ）
  ipcMain.on('stream-window-click', (event, point) => streamWindows.clickFrom(event.sender, {
    x: Number(point?.x),
    y: Number(point?.y)
  }));
  ipcMain.on('stream-window-capture', (event, capture) => streamWindows.setCapture(event.sender, capture === true));

  ipcMain.on('stream-bar-resize', (event, width) => {
    if (streamWindows.isBar(event.sender)) streamWindows.resizeBar(Number(width));
  });

  // 操作窓のボタン
  ipcMain.on('stream-bar-action', (event, action) => {
    if (!streamWindows.isBar(event.sender)) return;
    const kind = streamWindows.barKind();
    switch (action) {
      case 'close': streamWindows.close(kind); break;
      case 'dismiss': streamWindows.hideBar(); break;
      case 'move': streamWindows.startDrag('move'); break;
      case 'size': streamWindows.startDrag('size'); break;
      case 'drag-end': streamWindows.stopDrag(); break;
      case 'timer-toggle':
      case 'timer-reset':
        if (kind === 'timer') toMain('stream-timer-action', action);
        break;
      default: break;
    }
  });

  // ショートカットキー（Windows 全体で効く）。登録できなかったキーを返す
  ipcMain.handle('hotkeys-apply', guard((enabled, keys) => {
    globalShortcut.unregisterAll();
    const failures = [];
    if (!enabled || !keys || typeof keys !== 'object') return failures;
    for (const action of HOTKEY_ACTIONS) {
      const accelerator = typeof keys[action] === 'string' ? keys[action] : '';
      if (!accelerator) continue;
      try {
        if (!globalShortcut.register(accelerator, () => toMain('hotkey', action))) failures.push(accelerator);
      } catch {
        failures.push(accelerator);
      }
    }
    return failures;
  }));
}

module.exports = { registerStreamHandlers, HOTKEY_ACTIONS };

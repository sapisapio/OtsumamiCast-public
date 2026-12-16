const { app, BrowserWindow, screen } = require('electron');
// 設定ファイル（app-settings.json）のフォルダ。exe の横の settings
const settingsDir = () => process.env.OTS_USER_DATA;
const path = require('path');

let indicatorWindow = null;
let overlayWindow = null;
let barSize = null;
let barOffset = { x: 0, y: 0 };
let lastIndicatorBounds = null;
let lastIndicatorShape = '';
const INDICATOR_PANEL_WIDTH = 314;


function reinforceTopMost(targetWindow) {
  if (!targetWindow || targetWindow.isDestroyed()) return;
  try {
    // 他ソフトとの競合で背面に回るケースを減らす
    targetWindow.setAlwaysOnTop(true, 'screen-saver');
    targetWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    targetWindow.moveTop();
  } catch (error) {
    console.warn('[OVERLAY] 最前面の強制に失敗。通常設定で再試行します', error);
    targetWindow.setAlwaysOnTop(true);
  }
}

const loadWithRetry = require('./load-window');
const { getLocalOrigin } = require('../config/app-settings');

// ★ 最後に選ばれたテーマを覚えておく
let currentTheme = null;
const { readSettings, writeSettings } = require('../config/app-settings');
let saveTimer;
function saveBounds() {
  clearTimeout(saveTimer);
  if (!overlayWindow || overlayWindow.isDestroyed() || !indicatorWindow || indicatorWindow.isDestroyed()) return;
  try {
    const bounds = indicatorWindow.getBounds();
    const bar = barSize || bounds;
    writeSettings(settingsDir(), {
      overlay: overlayWindow.getBounds(),
      indicator: { x: bounds.x + barOffset.x, y: bounds.y + barOffset.y, width: bar.width, height: bar.height }
    });
  } catch (error) { console.error('表示領域を保存できませんでした', error); }
}
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveBounds, 200); }
function savedLayout() {
  const saved = readSettings(settingsDir());
  const o = saved.overlay || {};
  const i = saved.indicator || {};
  const width = Number.isFinite(o.width) ? Math.max(200, Math.min(8192, Math.round(o.width))) : 600;
  const height = Number.isFinite(o.height) ? Math.max(120, Math.min(8192, Math.round(o.height))) : 400;
  const primary = screen.getPrimaryDisplay().workArea;
  const point = { x: Number.isFinite(i.x) ? Math.round(i.x) : primary.x + primary.width - 270,
    y: Number.isFinite(i.y) ? Math.round(i.y) : primary.y + 20 };
  const visible = screen.getAllDisplays().some(({workArea: a}) =>
    point.x + 140 > a.x && point.x < a.x + a.width && point.y + 24 > a.y && point.y < a.y + a.height);
  if (!visible) { point.x = primary.x + primary.width - 270; point.y = primary.y + 20; }
  return { width, height, ...point,
    indicatorWidth: Number.isFinite(i.width) ? Math.max(140, Math.min(2000, Math.round(i.width))) : 250,
    indicatorHeight: Number.isFinite(i.height) ? Math.max(24, Math.min(500, Math.round(i.height))) : 30 };
}

/**
 * インジケーターウィンドウを作成
 */
function createIndicatorWindow() {
  const saved = savedLayout();
  // Windowsの通知バーは、サブメニューを開いても窓の横幅を変えない。
  // 空いている部分は窓の形から外し、背後のアプリへクリックを通す。
  const fixed = process.platform === 'win32' && typeof BrowserWindow.prototype.setShape === 'function';
  const width = fixed ? INDICATOR_PANEL_WIDTH : saved.indicatorWidth;
  barSize = { width: Math.min(width, saved.indicatorWidth), height: saved.indicatorHeight };
  barOffset = { x: width - barSize.width, y: 0 };

  indicatorWindow = new BrowserWindow({
    x: saved.x + saved.indicatorWidth - width,
    y: saved.y,
    width,
    height: saved.indicatorHeight,
    title: '通知バー',
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, '..', 'preload-overlay.js')
    }
  });

  loadWithRetry(
    indicatorWindow,
    `${getLocalOrigin()}/indicator.html`,
    path.join(__dirname, '..', 'public', 'indicator.html')
  );
  reinforceTopMost(indicatorWindow);
  indicatorWindow.setIgnoreMouseEvents(false);
  if (fixed) setIndicatorShape([{ ...barOffset, ...barSize }]);
  // 投稿一覧や投稿元IPを配信用のキャプチャに含めない。
  indicatorWindow.setContentProtection(true);

  // ★ 読み込み完了時に、覚えているテーマを一度だけ送る
  indicatorWindow.webContents.on('did-finish-load', () => {
    if (currentTheme) {
      indicatorWindow.webContents.send('feature-toggled', 'theme', currentTheme);
    }
  });
  
  indicatorWindow.on('close', saveBounds);
  indicatorWindow.on('closed', () => {
    if (overlayWindow) {
      overlayWindow.close();
    }
    indicatorWindow = null;
    barSize = null;
    lastIndicatorBounds = null;
    lastIndicatorShape = '';
  });

  ['show', 'focus', 'blur', 'restore'].forEach((eventName) => {
    indicatorWindow.on(eventName, () => reinforceTopMost(indicatorWindow));
  });
  
  // インジケーターをドラッグ → オーバーレイも追従（右端を揃える）
  indicatorWindow.on('move', () => {
    const bounds = indicatorWindow.getBounds();
    if (lastIndicatorBounds && bounds.x === lastIndicatorBounds.x && bounds.y === lastIndicatorBounds.y) return;
    scheduleSave();
    followIndicator(bounds);

  });
}

/**
 * オーバーレイウィンドウを作成
 */
function createOverlayWindow() {
  const saved = savedLayout();
  const anchor = indicatorAnchor(indicatorWindow.getBounds());
  
  overlayWindow = new BrowserWindow({
    x: anchor.right - saved.width,
    y: anchor.bottom - 2,
    width: saved.width,
    height: saved.height,
    title: '表示部',
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, '..', 'preload-overlay.js')
    }
  });

  loadWithRetry(
    overlayWindow,
    `${getLocalOrigin()}/overlay.html`,
    path.join(__dirname, '..', 'public', 'overlay.html')
  );
  reinforceTopMost(overlayWindow);
  overlayWindow.setIgnoreMouseEvents(false);

  // DevToolsの自動表示は無効化

  // ★ こっちも読み込み完了時にテーマを送る
  overlayWindow.webContents.on('did-finish-load', () => {
    console.log('[OVERLAY] overlay.html 読み込み完了');
    if (currentTheme) {
      overlayWindow.webContents.send('feature-toggled', 'theme', currentTheme);
    }
  });

  overlayWindow.on('resize', scheduleSave);
  overlayWindow.on('move', scheduleSave);
  overlayWindow.on('close', saveBounds);
  overlayWindow.on('closed', () => {
    overlayWindow = null;
  });

  ['show', 'focus', 'blur', 'restore'].forEach((eventName) => {
    overlayWindow.on(eventName, () => {
      reinforceTopMost(overlayWindow);
      if (indicatorWindow && !indicatorWindow.isDestroyed()) indicatorWindow.moveTop();
    });
  });
}

/**
 * オーバーレイをリサイズ（右端固定、左端を動かす）
 */
function resizeOverlay(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return;
  width = Math.max(200, Math.min(8192, width));
  height = Math.max(120, Math.min(8192, height));
  if (overlayWindow && indicatorWindow) {
    const anchor = indicatorAnchor(indicatorWindow.getBounds());
    
    // オーバーレイをリサイズ（右端固定、左に伸びる）
    overlayWindow.setBounds({
      x: anchor.right - Math.round(width),
      y: anchor.bottom - 2,
      width: Math.round(width),
      height: Math.round(height)
    });
  }
}

/**
 * インジケーターをリサイズ（右端固定）
 */
function indicatorAnchor(bounds) {
  return {
    right: bounds.x + barOffset.x + barSize.width,
    bottom: bounds.y + barOffset.y + barSize.height
  };
}

function followIndicator(bounds) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const { right, bottom } = indicatorAnchor(bounds);
  const { x, y, width } = overlayWindow.getBounds();
  if (x !== right - width || y !== bottom - 2) overlayWindow.setPosition(right - width, bottom - 2);
}

function setIndicatorShape(rectangles) {
  const shape = JSON.stringify(rectangles);
  if (shape === lastIndicatorShape) return;
  indicatorWindow.setShape(rectangles);
  lastIndicatorShape = shape;
}

function resizeIndicator(menuWidth, menuHeight, barWidth, barHeight) {
  if (!indicatorWindow || ![menuWidth, menuHeight, barWidth, barHeight].every(Number.isFinite)) return;
  const bounds = indicatorWindow.getBounds();
  const { right, bottom } = indicatorAnchor(bounds);
  const top = bottom - barSize.height;
  const fixed = process.platform === 'win32' && typeof indicatorWindow.setShape === 'function';
  const previousBarHeight = barSize.height;
  barSize = { width: Math.min(314, Math.max(140, Math.round(barWidth))),
    height: Math.min(80, Math.max(24, Math.round(barHeight))) };
  const width = Math.max(barSize.width, fixed ? INDICATOR_PANEL_WIDTH : menuHeight > 0 ? Math.min(480, Math.round(menuWidth)) : 0);
  const height = Math.min(480, Math.max(0, Math.round(menuHeight)));
  const bar = { x: right - barSize.width, y: top, ...barSize };
  const work = (screen.getDisplayMatching?.(bar) || screen.getPrimaryDisplay()).workArea;
  const panel = { x: right - width, y: top - height, width, height };
  if (height && panel.y < work.y) {
    const overlay = overlayWindow?.getBounds();
    const left = (overlay?.x ?? bar.x) - width;
    if (fixed && left >= work.x) {
      panel.x = left;
      panel.y = Math.min(top, work.y + work.height - height);
    } else if (fixed && right + width <= work.x + work.width) {
      panel.x = right;
      panel.y = Math.min(top, work.y + work.height - height);
    } else {
      panel.y = top + bar.height;
      panel.height = Math.min(height, Math.max(0, work.y + work.height - panel.y));
    }
  }
  const x = Math.min(right - width, panel.x);
  const y = Math.min(top, panel.y);
  const next = { x, y, width: Math.max(right, panel.x + panel.width) - x,
    height: Math.max(top + bar.height, panel.y + panel.height) - y };
  barOffset = { x: bar.x - x, y: bar.y - y };
  const menuOffset = { x: panel.x - x, y: panel.y - y };
  lastIndicatorBounds = next;
  if (Object.keys(next).some(key => next[key] !== bounds[key])) indicatorWindow.setBounds(next);
  if (fixed) {
    const rectangles = [{ ...barOffset, ...barSize }];
    if (panel.height) rectangles.push({ ...menuOffset, width: panel.width, height: panel.height });
    setIndicatorShape(rectangles);
  }
  if (previousBarHeight !== bar.height) followIndicator(next);
  const [contentWidth, contentHeight] = indicatorWindow.getContentSize?.() ?? [next.width, next.height];
  return {
    width: contentWidth, height: contentHeight,
    barRight: next.width - barOffset.x - barSize.width, barTop: barOffset.y,
    menu: menuOffset, menuHeight: panel.height
  };
}

/**
 * オーバーレイ・インジケーターにメッセージ送信
 */
function sendToOverlay(channel, ...args) {
  // ★ テーマイベントのときは現在値を保存
  if (channel === 'feature-toggled') {
    const [feature, value] = args;
    if (feature === 'theme') {
      currentTheme = value;
    }
  }

  console.log(`[OVERLAY] メッセージ送信: ${channel}`, args);

  if (indicatorWindow && !indicatorWindow.isDestroyed()) {
    indicatorWindow.webContents.send(channel, ...args);
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send(channel, ...args);
  }
}

/**
 * クリックを透過/非透過にする
 */
function setClickThrough(enabled) {
  if (overlayWindow) {
    overlayWindow.setIgnoreMouseEvents(enabled, { forward: true });
  }
}

/**
 * オーバーレイを開く
 */
function openOverlay() {
  if (!indicatorWindow) {
    createIndicatorWindow();
    createOverlayWindow();
  } else if (!overlayWindow) {
    createOverlayWindow();
  }

  reinforceTopMost(overlayWindow);
  reinforceTopMost(indicatorWindow);
}

/**
 * オーバーレイを閉じる
 */
function closeOverlay() {
  saveBounds();
  if (overlayWindow) {
    overlayWindow.close();
    overlayWindow = null;
  }
  if (indicatorWindow) {
    indicatorWindow.close();
    indicatorWindow = null;
  }
}

function sendToIndicator(channel, ...args) {
  if (indicatorWindow && !indicatorWindow.isDestroyed()) indicatorWindow.webContents.send(channel, ...args);
}

function sendToDisplay(channel, ...args) {
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.webContents.send(channel, ...args);
}

module.exports = {
  isIndicator: sender => sender === indicatorWindow?.webContents,
  isDisplay: sender => sender === overlayWindow?.webContents,
  sendToIndicator,
  sendToDisplay,
  openOverlay,
  closeOverlay,
  setClickThrough,
  resizeOverlay,
  resizeIndicator,
  sendToOverlay
};

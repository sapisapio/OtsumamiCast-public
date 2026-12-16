/**
 * 配信向けの窓（OBS のウィンドウキャプチャで取り込む透過窓）
 *
 * テロップ・配信コメント・自由テロップ・時計・タイマー。クリックは普段は下の窓へ素通りし、
 * 描かれている部分（テロップの帯や文字、時計の本体など）の上でだけ受け取る。
 * そこをクリックすると、クリックした位置に別の小さな窓（キャンセル・移動・サイズ・×）が重なって出て、
 * 窓の範囲を点線の枠で示す。ほかの所をクリックした瞬間（操作窓から入力が外れたとき）、
 * またはもう一度クリックすると閉じる。操作窓は別の窓なのでキャプチャには映らないが、
 * 点線の枠は開いている間だけ映る。配信向けの窓はフォーカスを取らない。
 */

const { app, BrowserWindow, screen } = require('electron');
// 設定ファイル（app-settings.json）のフォルダ。exe の横の settings
const settingsDir = () => process.env.OTS_USER_DATA;
const path = require('path');
const loadWithRetry = require('./load-window');
const { getLocalOrigin, readSettings, writeSettings } = require('../config/app-settings');

// left / top は初めて開くときの位置（主モニターの作業領域から。重ならないようにずらす）
const KINDS = {
  telop: { title: 'おつまみキャスト テロップ', width: 960, height: 220, left: 40, top: 40 },
  comments: { title: 'おつまみキャスト 配信コメント', width: 420, height: 520, left: 1020, top: 40 },
  freeTelop: { title: 'おつまみキャスト 自由テロップ', width: 640, height: 120, left: 40, top: 300 },
  clock: { title: 'おつまみキャスト 時計', width: 300, height: 110, left: 40, top: 460 },
  timer: { title: 'おつまみキャスト タイマー', width: 300, height: 130, left: 360, top: 460 }
};
const BAR_HEIGHT = 26;

const windows = new Map();     // kind → BrowserWindow
const lastData = new Map();    // kind → 最後に送った内容（窓を開き直したときに送る）
let bar = null;
let barKind = null;
let drag = null;               // { kind, timer }
let onClosed = () => {};

function savedBounds(kind) {
  const all = readSettings(settingsDir()).streamWindows || {};
  const saved = all[kind] || {};
  const base = KINDS[kind];
  const primary = screen.getPrimaryDisplay().workArea;
  const bounds = {
    width: Number.isFinite(saved.width) ? Math.max(80, Math.min(8192, Math.round(saved.width))) : base.width,
    height: Number.isFinite(saved.height) ? Math.max(40, Math.min(8192, Math.round(saved.height))) : base.height,
    x: Number.isFinite(saved.x) ? Math.round(saved.x) : primary.x + Math.min(base.left, Math.max(0, primary.width - base.width)),
    y: Number.isFinite(saved.y) ? Math.round(saved.y) : primary.y + Math.min(base.top, Math.max(0, primary.height - base.height))
  };
  // モニターを外した、大きくしすぎたなどで画面からはみ出していたら、いちばん近いモニターに収める
  return fitToDisplay(bounds);
}

/** 窓がモニターの作業領域（タスクバーを除く）からはみ出さないようにする */
function fitToDisplay(bounds) {
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height))
  };
}

function saveBounds(kind) {
  const win = windows.get(kind);
  if (!win || win.isDestroyed()) return;
  const dir = settingsDir();
  const all = readSettings(dir).streamWindows || {};
  writeSettings(dir, { streamWindows: { ...all, [kind]: win.getBounds() } });
}

function isOpen(kind) {
  const win = windows.get(kind);
  return !!win && !win.isDestroyed();
}

function open(kind) {
  if (!KINDS[kind]) return;
  if (isOpen(kind)) return;
  const win = new BrowserWindow({
    ...savedBounds(kind),
    title: KINDS[kind].title,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload-stream.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  // ページの title で窓の名前が変わらないようにする（OBS は窓の名前で探す）
  win.on('page-title-updated', (event) => event.preventDefault());
  // 普段はクリックを下の窓へ素通りさせる。マウスの動きだけは窓へ届け（forward）、
  // 描かれている部分に乗ったときだけ、画面側から受け取りに切り替えてもらう
  win.setIgnoreMouseEvents(true, { forward: true });
  win.once('ready-to-show', () => win.showInactive());
  win.webContents.on('did-finish-load', () => {
    if (lastData.has(kind)) win.webContents.send('stream-data', lastData.get(kind));
  });
  win.on('closed', () => {
    windows.delete(kind);
    if (barKind === kind) hideBar();
    onClosed(kind);
  });
  loadWithRetry(win, `${getLocalOrigin()}/stream.html?kind=${kind}`, null);
  windows.set(kind, win);
}

function close(kind) {
  const win = windows.get(kind);
  if (!win || win.isDestroyed()) return;
  saveBounds(kind);
  win.close();
}

function toggle(kind) {
  if (isOpen(kind)) close(kind);
  else open(kind);
  return isOpen(kind);
}

/** 窓の中身を更新する。閉じていても覚えておき、開いたときに送る */
function send(kind, payload) {
  if (!KINDS[kind]) return;
  lastData.set(kind, payload);
  const win = windows.get(kind);
  if (win && !win.isDestroyed()) win.webContents.send('stream-data', payload);
}

function openKinds() {
  return Object.keys(KINDS).filter(isOpen);
}

// ---------- 操作用の小さな窓 ----------

function ensureBar() {
  if (bar && !bar.isDestroyed()) return bar;
  bar = new BrowserWindow({
    width: 240,
    height: BAR_HEIGHT,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    // 入力を受け取れるようにして、ほかの所がクリックされた（入力が外れた）ことを知る
    focusable: true,
    show: false,
    // 普通の窓は Windows が高さを 39px より低くさせないので、透明な窓にして背景は画面側で塗る
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    title: 'おつまみキャスト 操作',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload-stream.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  bar.setAlwaysOnTop(true, 'screen-saver');
  // ほかの所をクリックした瞬間に閉じる（誤クリック対策）。ドラッグ中は閉じない
  bar.on('blur', () => {
    if (!drag) hideBar();
  });
  // 初めて作った直後は読み込みが終わっておらず、送った知らせが届かない。
  // 読み込みが終わったら、今どの窓のメニューか（タイマーならボタンを足す）を送り直す
  bar.webContents.on('did-finish-load', () => {
    if (barKind) bar.webContents.send('stream-bar', { kind: barKind, timer: barKind === 'timer' });
  });
  bar.on('closed', () => { bar = null; barKind = null; });
  loadWithRetry(bar, `${getLocalOrigin()}/stream-bar.html`, null);
  return bar;
}

/** 操作窓を、画面上の point（クリックした位置）に重ねて出す */
function showBar(kind, point) {
  const win = windows.get(kind);
  if (!win) return;
  const b = ensureBar();
  if (barKind !== kind) {
    if (barKind) setOutline(barKind, false);
    barKind = kind;
    b.webContents.send('stream-bar', { kind, timer: kind === 'timer' });
  }
  const [width, height] = b.getSize();
  const at = point || screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(at).workArea;
  // クリックした位置を左上にして重ね、画面の外へははみ出さない
  b.setPosition(
    Math.max(area.x, Math.min(Math.round(at.x), area.x + area.width - width)),
    Math.max(area.y, Math.min(Math.round(at.y), area.y + area.height - height))
  );
  setOutline(kind, true);
  b.show();
  // クリックした窓が前に出てくるので、操作窓を一番前に出し直す
  b.moveTop();
  b.focus();
}

/** 操作窓の幅をボタンの合計に合わせる（画面の端からははみ出さない） */
function resizeBar(width) {
  if (!bar || bar.isDestroyed() || !Number.isFinite(width)) return;
  const w = Math.max(80, Math.min(800, Math.round(width)));
  const { x, y } = bar.getBounds();
  const area = screen.getDisplayNearestPoint({ x, y }).workArea;
  bar.setBounds({ x: Math.max(area.x, Math.min(x, area.x + area.width - w)), y, width: w, height: BAR_HEIGHT });
}

function hideBar() {
  if (barKind) setOutline(barKind, false);
  if (bar && !bar.isDestroyed() && bar.isVisible()) bar.hide();
  barKind = null;
}

/** 操作窓を開いている間、窓の範囲を点線の枠で示す */
function setOutline(kind, on) {
  const win = windows.get(kind);
  if (win && !win.isDestroyed()) win.webContents.send('stream-outline', on);
}

/** 描かれている部分にマウスが乗った / 離れた：その間だけクリックを受け取る */
function setCapture(webContents, capture) {
  const win = [...windows.values()].find((w) => !w.isDestroyed() && w.webContents === webContents);
  if (!win) return;
  if (capture) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
}

/**
 * 窓がクリックされた：クリックした位置にその窓の操作窓を出す。出ていれば消す
 * @param {{x: number, y: number}} [clientPoint] 窓の中でのクリック位置
 */
function clickFrom(webContents, clientPoint) {
  const entry = [...windows].find(([, win]) => !win.isDestroyed() && win.webContents === webContents);
  if (!entry) return;
  const [kind, win] = entry;
  if (barKind === kind && bar && !bar.isDestroyed() && bar.isVisible()) {
    hideBar();
    return;
  }
  const bounds = win.getBounds();
  const valid = clientPoint && Number.isFinite(clientPoint.x) && Number.isFinite(clientPoint.y);
  showBar(kind, valid ? { x: bounds.x + clientPoint.x, y: bounds.y + clientPoint.y } : null);
}

/** 操作窓の「移動」「サイズ」をドラッグしている間、カーソルに合わせて窓を動かす */
function startDrag(mode) {
  const win = windows.get(barKind);
  if (!win || (mode !== 'move' && mode !== 'size')) return;
  stopDrag();
  const kind = barKind;
  const start = win.getBounds();
  const barStart = bar.getBounds();
  const origin = screen.getCursorScreenPoint();
  const timer = setInterval(() => {
    if (win.isDestroyed()) return stopDrag();
    const point = screen.getCursorScreenPoint();
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    if (mode === 'move') {
      win.setPosition(start.x + dx, start.y + dy);
      // 操作窓も一緒に動かす
      if (bar && !bar.isDestroyed()) bar.setPosition(barStart.x + dx, barStart.y + dy);
    } else {
      // 透過窓の setSize は、一度広げた大きさが最小の大きさとして残り、縮められなくなる。
      // 最小の大きさを戻してから setBounds で変える
      // 右下はモニターの端まで（下にはみ出すと、下に寄せた文字が見えなくなる）
      const area = screen.getDisplayMatching(start).workArea;
      win.setMinimumSize(80, 40);
      win.setBounds({
        x: start.x,
        y: start.y,
        width: Math.max(80, Math.min(start.width + dx, area.x + area.width - start.x)),
        height: Math.max(40, Math.min(start.height + dy, area.y + area.height - start.y))
      });
    }
  }, 16);
  drag = { kind, timer };
}

function stopDrag() {
  if (!drag) return;
  clearInterval(drag.timer);
  saveBounds(drag.kind);
  drag = null;
}

function closeAll() {
  stopDrag();
  for (const kind of [...windows.keys()]) close(kind);
  if (bar && !bar.isDestroyed()) bar.destroy();
}

module.exports = {
  KINDS,
  open,
  close,
  toggle,
  send,
  isOpen,
  openKinds,
  closeAll,
  startDrag,
  stopDrag,
  barKind: () => barKind,
  clickFrom,
  hideBar,
  resizeBar,
  setCapture,
  isBar: (webContents) => !!bar && !bar.isDestroyed() && bar.webContents === webContents,
  setOnClosed: (callback) => { onClosed = callback; }
};

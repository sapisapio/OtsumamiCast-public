/**
 * 動画スタンプの下ごしらえ（ffmpeg の代わり）。
 * 見えない画面（media-worker.html）で、Electron の動画・音声の部品を使って
 * 大きさ・長さの読み取り、サムネイル、音量の計測を行う。
 *
 * ffmpeg を同梱しなくてよくなる（約200MB）うえ、他人が送ってきた動画を読むのが
 * Chromium の守りの固い仕組み（サンドボックス）の中になるので安全にもなる。
 * 読めるのは Chromium が再生できる動画（一般的な mp4・webm）だけだが、
 * スタンプを流すオーバーレイも同じ部品なので、それ以外はもともと流せない。
 */
const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { getLocalOrigin } = require('../config/app-settings');

const TIMEOUTS = { probe: 20000, still: 60000, frames: 60000, loudness: 300000 };

let win = null;
let ready = null;          // 画面の準備ができたら解決する Promise
let nextId = 1;
const pending = new Map(); // id → { resolve, reject, timer }
let queue = Promise.resolve();

function ensureWindow() {
  if (win && !win.isDestroyed()) return ready;
  win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload-media.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  const contents = win.webContents;
  ready = new Promise((resolve, reject) => {
    const onReady = (event) => {
      if (event.sender !== contents) return;
      ipcMain.removeListener('media-ready', onReady);
      resolve();
    };
    ipcMain.on('media-ready', onReady);
    contents.once('did-fail-load', (event, code, description) => reject(new Error(`下ごしらえの画面を開けません: ${description}`)));
  });
  win.on('closed', () => {
    win = null;
    ready = null;
    for (const [id, job] of pending) {
      clearTimeout(job.timer);
      job.reject(new Error('下ごしらえの画面が閉じました'));
      pending.delete(id);
    }
  });
  win.loadURL(`${getLocalOrigin()}/media-worker.html`);
  return ready;
}

ipcMain.on('media-result', (event, message) => {
  if (!win || event.sender !== win.webContents) return;
  const job = pending.get(message?.id);
  if (!job) return;
  pending.delete(message.id);
  clearTimeout(job.timer);
  if (message.ok) job.resolve(message.result);
  else job.reject(new Error(message.error || '下ごしらえに失敗しました'));
});

/** 仕事を1つずつ順番に行う（同時に動画をいくつも開かない） */
function run(type, file, options = {}) {
  const task = queue.then(async () => {
    await ensureWindow();
    const id = nextId++;
    const url = `${getLocalOrigin()}/stamps/${encodeURIComponent(path.basename(file))}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`下ごしらえが時間内に終わりませんでした (${TIMEOUTS[type] / 1000}秒)`));
        // 固まっているかもしれないので、画面を作り直す
        if (win && !win.isDestroyed()) win.destroy();
      }, TIMEOUTS[type] || 60000);
      pending.set(id, { resolve, reject, timer });
      win.webContents.send('media-job', { id, type, url, ...options });
    });
  });
  queue = task.catch(() => {});
  return task;
}

/** stamp-handler.js が使う形 */
const backend = {
  /** @returns {Promise<{width:number,height:number,duration:number}>} */
  probe: (file) => run('probe', file),
  /** @returns {Promise<Buffer>} PNG */
  still: async (file, size) => Buffer.from((await run('still', file, { size })).png, 'base64'),
  /** @returns {Promise<{frames: Buffer[], delayMs: number}>} PNG のコマ */
  frames: async (file, size) => {
    const result = await run('frames', file, { size, fps: 6, seconds: 2 });
    return { frames: result.frames.map((frame) => Buffer.from(frame, 'base64')), delayMs: result.delayMs };
  },
  /** @returns {Promise<number>} LUFS */
  loudness: async (file) => (await run('loudness', file)).lufs,
  close() {
    if (win && !win.isDestroyed()) win.destroy();
  }
};

module.exports = backend;

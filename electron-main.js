/**
 * OtsumamiCast - Electronメインプロセス
 * 
 * Electronアプリケーションの起動・管理
 */

const { app, dialog, globalShortcut } = require('electron');
const path = require('path');

// WebRTCがWindowsのマイク入力音量を自動変更しないようにする。
app.commandLine.appendSwitch('disable-features', 'WebRtcAllowInputVolumeAdjustment');

if (process.platform === 'win32') {
  app.setAppUserModelId('com.otsumamicast.app');
}

// 引っ越しツールの下請け：インストール版の画面の設定（localStorage）を読むだけで終わる
const prefsReaderAt = process.argv.indexOf('--read-legacy-prefs');
if (prefsReaderAt !== -1) {
  const [dir, port, out] = process.argv.slice(prefsReaderAt + 1, prefsReaderAt + 4);
  require('./migration/legacy-move').runPrefsReader(app, dir, Number(port) || 7244, out);
  return;
}

/** このアプリをもう一度起動する（引数を付けて） */
function relaunch(args = []) {
  const { spawn } = require('child_process');
  spawn(process.execPath, [...(process.defaultApp ? [app.getAppPath()] : []), ...args], { detached: true, stdio: 'ignore' }).unref();
}

// データは exe の横（stamps・images・settings・cache）に置く。画面の一時ファイルも cache へ。
// 二重起動の確認より前に決める（確認の印は cache に置かれるので、フォルダごとに別になる）
const { resolveDataPaths, checkWritable } = require('./config/data-paths');
const dataPaths = resolveDataPaths(app);
const notWritable = checkWritable(dataPaths);
if (notWritable) {
  dialog.showErrorBox('このフォルダには保存できません',
    `おつまみキャストは、exe と同じフォルダにスタンプや設定を保存します。
` +
    `今の場所（${dataPaths.root}）には書き込めませんでした。

` +
    `「Program Files」の下などを避けて、デスクトップやドキュメントなど自分のフォルダへ、` +
    `「おつまみキャスト」フォルダごと移してから起動してください。

詳しい理由: ${notWritable}`);
  app.exit(1);
  return;
}
app.setPath('userData', dataPaths.cache);
process.env.OTS_DATA_ROOT = dataPaths.root;
process.env.OTS_USER_DATA = dataPaths.settings;

function recoverInterruptedMove() {
  try {
    if (require('./migration/recovery').recoverMove(dataPaths)) {
      app.whenReady().then(() => dialog.showMessageBox({
        type: 'info',
        title: '引っ越しツール',
        message: '中断した引っ越しを取り消し、移行前のデータを復元しました。',
      }));
    }
    return true;
  } catch (error) {
    dialog.showErrorBox('引っ越しの復旧', error.message);
    app.exit(1);
    return false;
  }
}

// 引っ越しツール（引っ越しツール.bat が --migrate を付けて起動する）
if (process.argv.includes('--migrate')) {
  if (!app.requestSingleInstanceLock()) {
    dialog.showErrorBox('引っ越しツール', 'このフォルダのおつまみキャスト、または引っ越しツールを終了してから開いてください。');
    app.exit(1);
    return;
  }
  if (!recoverInterruptedMove()) return;
  // 進捗の窓を閉じた後も、完了ダイアログまではツールを終了しない。
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    let launch = false;
    try {
      launch = await require('./migration/legacy-move').runMoveTool(app, dataPaths);
    } catch (error) {
      dialog.showErrorBox('引っ越しツール', `思わぬエラーで止まりました。古いデータはそのまま残っています。
${error.message}`);
    }
    app.releaseSingleInstanceLock();
    if (launch) relaunch();
    app.exit(0);
  });
  return;
}

// 二重起動防止
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  return;
}

if (!recoverInterruptedMove()) return;

const settings = require('./config/app-settings');
const savedSettings = settings.readSettings(process.env.OTS_USER_DATA);
process.env.PORT = String(settings.validPort(process.env.PORT) ? Number(process.env.PORT) :
  (settings.validPort(savedSettings.port) ? Number(savedSettings.port) : 7244));

// ウィンドウ管理モジュール
const mainWindow = require('./windows/main-window');
const overlayManager = require('./windows/overlay-manager');
const streamWindows = require('./windows/stream-windows');
const resWindow = require('./windows/res-window');
const stampMonitor = require('./windows/stamp-monitor-window');
const mediaWorker = require('./windows/media-worker');

// IPCハンドラー
const { registerIpcHandlers } = require('./ipc/handlers');

let serverStarted = false;
let serverModule;
let mainBrowserWindow;

/**
 * WebSocketサーバーを起動
 */
function startServer() {
  if (serverStarted) {
    console.log('[MAIN] サーバーは既に起動済みです');
    return;
  }
  serverStarted = true;

  console.log('[MAIN] データのフォルダ:', process.env.OTS_DATA_ROOT);
  console.log('[MAIN] server/index.js を起動します...');
  
  // サーバーの待受開始を待ってから画面を作成する
  serverModule = require(path.join(__dirname, 'server', 'index.js'));
  return serverModule.ready;
}

/**
 * インストール版のデータが見つかり、このフォルダにまだデータが無いときに一度だけ聞く。
 * @returns {Promise<boolean>} 引っ越しツールへ切り替えた（このまま終わる）なら true
 */
async function offerMoveTool() {
  const move = require('./migration/legacy-move');
  const saved = settings.readSettings(process.env.OTS_USER_DATA);
  if (saved.moveToolDismissed === true || move.hasData(dataPaths)) return false;
  const legacy = move.findLegacy(app);
  if (!legacy) return false;
  const { response } = await dialog.showMessageBox({
    type: 'question', title: 'おつまみキャスト', buttons: ['引っ越しツールで移す', 'あとで', '今後表示しない'], defaultId: 0, cancelId: 1,
    message: 'インストール版のデータが見つかりました。',
    detail: `スタンプ ${legacy.stampCount} 件などが、インストール版の場所（${legacy.dir}）に残っています。
` +
      'このフォルダへ移すと、そのまま使えます（同梱の「引っ越しツール.bat」からも移せます）。'
  });
  if (response === 2) settings.writeSettings(process.env.OTS_USER_DATA, { moveToolDismissed: true });
  if (response !== 0) return false;
  relaunch(['--migrate']);
  app.exit(0);
  return true;
}

/**
 * アプリ初期化
 */
app.whenReady().then(async () => {
  console.log('[MAIN] アプリ準備完了');
  console.log('[MAIN] isPackaged:', app.isPackaged);
  // すべての窓に共通の守り（別の窓・外のページへの移動・webview・権限）
  require('./windows/window-security').installWindowGuards(app, require('electron').session.defaultSession);

  // インストール版のデータがあるのに、このフォルダが空なら、引っ越しツールを案内する
  if (await offerMoveTool()) return;
  // インストール版をアンインストールしたあとの残り（空のフォルダ・インストーラーの控え）を片付ける
  const leftovers = require('./migration/legacy-move').cleanupLegacyLeftovers();
  if (leftovers.length) console.log('[MAIN] インストール版の残りを片付けました:', leftovers.join(', '));

  try { await startServer(); } catch (error) {
    dialog.showErrorBox('サーバーを起動できません', 'ポート ' + process.env.PORT + ' を使用できません。別のアプリが使用していないか確認してください。\n設定ファイル: ' + path.join(process.env.OTS_USER_DATA, 'app-settings.json') + '\n' + error.message);
    app.exit(1);
    return;
  }

  // 動画スタンプの下ごしらえ（大きさ・サムネイル・音量）は、ffmpeg ではなく見えない画面で行う
  require('./server/stamp-handler').setMediaBackend(mediaWorker);

  // メインウィンドウ作成
  mainBrowserWindow = mainWindow.createMainWindow();

  // ウィンドウが閉じられたときの処理
  mainBrowserWindow.on('closed', () => {
    stampMonitor.close();
    overlayManager.closeOverlay();
    streamWindows.closeAll();
    mainBrowserWindow = null;

    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
  
  // IPCハンドラーを登録
  registerIpcHandlers(mainWindow, null, overlayManager);
  // お絵かきタブを開かなくても、届いたお絵かきスタンプを確認画面と履歴に残す。
  require('./ipc/handlers').startDrawing();

  // 前回レス欄を別窓にしていたら、別窓で開き直す
  if (settings.readSettings(process.env.OTS_USER_DATA).resViewer?.popped === true) resWindow.open();

  // Mac 用の再アクティブ処理
  app.on('activate', () => {
    if (!mainBrowserWindow) {
      mainBrowserWindow = mainWindow.createMainWindow();
    }
  });
});

/**
 * 全ウィンドウが閉じられたとき
 */
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

/**
 * 終わる前に、窓を閉じて、設定やスタンプ一覧を保存しきる。
 * 保存が終わるまでは、何度「終了」が来ても止めておく。メイン画面を閉じたあと、ほかの窓も
 * 閉じると window-all-closed からもう一度 app.quit() が来るため、ここで通してしまうと
 * 保存の途中でアプリが終わり、閉じる直前の変更が残らない（書きかけの一時ファイルも残る）。
 */
const SHUTDOWN_LIMIT_MS = 15000; // 万一保存が戻ってこなくても、これ以上は待たない
let shutdownState = 'running';   // 'running' → 'saving' → 'done'
app.on('before-quit', (event) => {
  if (shutdownState === 'done' || !serverModule) return;
  event.preventDefault();
  if (shutdownState === 'saving') return;
  shutdownState = 'saving';
  try { settings.flushSettings(); } catch (error) { console.error('[Settings] 終了時の保存に失敗:', error); }
  resWindow.closeForQuit();
  stampMonitor.close();
  mediaWorker.close();
  overlayManager.closeOverlay();
  streamWindows.closeAll();
  const limit = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_LIMIT_MS));
  Promise.race([serverModule.shutdown(), limit])
    .catch(console.error)
    .finally(() => {
      // 窓を閉じている間に届いた最後の変更も書き出す。
      try { settings.flushSettings(); } catch (error) { console.error('[Settings] 終了時の保存に失敗:', error); }
      shutdownState = 'done';
      app.quit();
    });
});

// ショートカットキーを Windows に返す
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

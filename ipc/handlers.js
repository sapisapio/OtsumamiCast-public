const { app, dialog, ipcMain, shell } = require('electron');
const { checkLatestRelease } = require('./release-check');
// 設定ファイル（app-settings.json）のフォルダ。exe の横の settings
const settingsDir = () => process.env.OTS_USER_DATA;
const settings = require('../config/app-settings');
const { registerBbsHandlers } = require('./bbs-handlers');
const { registerStreamHandlers } = require('./stream-handlers');
const resWindow = require('../windows/res-window');
const stampMonitor = require('../windows/stamp-monitor-window');
let drawing = null;
const { lanMonitor } = require('../server/lan-monitor');
const { registerPrefsHandlers } = require('./prefs-handlers');
// ★ M3対策 (2026-10-27): sender のフレーム URL がアプリ自身のページかを
// windows/window-security.js と同じ基準で検証する。ポート設定系ハンドラで
// 既にやっていた isMain 検査を、全中継・全ファイル系ハンドラへ横展開する
// （ウィンドウが外部オリジンへ遷移した場合や、未知の webContents からの
// 送信を遮断する多層防御）。
const { isAppPageUrl, isSafeExternalUrl } = require('../windows/window-security');

/**
 * IPCハンドラーを登録
 */
// 2番目の引数は、以前の動画の窓のための場所（今は使わない）
function registerIpcHandlers(mainWindow, _removedVideoWindow, overlayManager) {
  const isMain = (event) => event.sender === mainWindow.getMainWindow()?.webContents &&
    event.senderFrame?.url?.startsWith(settings.getLocalOrigin() + '/');
  // レス欄の持ち主：別窓が開いていれば別窓、なければメイン画面。読み上げ・配信向けの窓は両方から受ける
  const isResWindow = (event) => event.sender === resWindow.getWindow()?.webContents &&
    event.senderFrame?.url?.startsWith(settings.getLocalOrigin() + '/');
  const isResHost = (event) => isMain(event) || isResWindow(event);
  const resHost = () => resWindow.getWindow() || mainWindow.getMainWindow();

  const isAppSender = (event) => {
    try {
      return isAppPageUrl(event.senderFrame ? event.senderFrame.url : '');
    } catch (error) {
      return false;
    }
  };
  ipcMain.handle('open-external', (event, url) => {
    if (!isAppSender(event) || !isSafeExternalUrl(url)) throw new Error('HTTP/HTTPSのリンクだけを開けます');
    return shell.openExternal(url);
  });

  // 検証済みのアプリページからの送信だけをハンドラへ通す ipcMain.on ラッパ
  // （ipcOn に束縛しておくのは、下の置換がここ自身を置換して再帰しないようにするため）
  const ipcOn = ipcMain.on.bind(ipcMain);
  const onApp = (channel, handler) => ipcOn(channel, (event, ...args) => {
    if (!isAppSender(event)) {
      console.warn('[IPC] 未検証ウィンドウからの送信を破棄:', channel);
      return;
    }
    handler(event, ...args);
  });
  let releaseCheck;
  ipcMain.handle('check-latest-release', (event) => {
    if (!isMain(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('許可されていない画面です');
    releaseCheck ??= checkLatestRelease(app.getVersion());
    return releaseCheck;
  });
  ipcMain.handle('get-server-port', (event) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    return { current: settings.getPort(), saved: settings.readSettings(settingsDir()).port || settings.getPort() };
  });
  ipcMain.handle('get-upnp-auto-open', (event) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    return settings.readSettings(settingsDir()).upnpAutoOpen === true;
  });
  ipcMain.handle('save-upnp-auto-open', (event, enabled) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    settings.writeSettings(settingsDir(), { upnpAutoOpen: enabled === true });
    return enabled === true;
  });
  ipcMain.handle('save-server-port', (event, port) => {
    if (!isMain(event) || !settings.validPort(port)) throw new Error('ポートは1〜65535で指定してください');
    settings.writeSettings(settingsDir(), { port: Number(port) });
    return { saved: Number(port) };
  });
  for (const [channel, action] of [
    ['stamp-admin-list', (server) => server.getAppStampList()],
    ['stamp-admin-add', (server, kind, input) => server.addStampFromApp(kind, input)],
    ['stamp-admin-import-folder', (server) => server.importAppStampFolder()]
  ]) ipcMain.handle(channel, async (event, ...args) => {
    if (!isMain(event)) throw new Error('PC本体の管理画面だけで使用できます');
    const server = require('../server/index');
    await server.ready;
    return action(server, ...args);
  });

  let importingStampCast = false;
  ipcMain.handle('stamp-admin-import-stamp-cast', async event => {
    if (!isMain(event) || event.senderFrame !== event.sender.mainFrame) {
      throw Error('PC本体の管理画面だけで使用できます');
    }
    if (importingStampCast) throw Error('すたんぷきゃすとの取り込みを実行中です');
    importingStampCast = true;
    try {
      const window = mainWindow.getMainWindow();
      const chosen = await dialog.showOpenDialog(window, {
        title: 'すたんぷきゃすとの room フォルダを選択',
        properties: ['openDirectory']
      });
      if (chosen.canceled || !chosen.filePaths.length) return null;
      const { readStampCastBackup } = require('../server/stamp-cast-import');
      const backup = await readStampCastBackup(chosen.filePaths[0]);
      const tagCount = new Set(backup.records.flatMap(record => record.tags)).size;
      const confirmation = await dialog.showMessageBox(window, {
        type: 'question', buttons: ['取り込む', 'キャンセル'], defaultId: 1, cancelId: 1,
        message: `スタンプ${backup.records.length}件とタグ${tagCount}種類を取り込みますか？`,
        detail: '画像とタグをコピーしてサムネイルを作成します。この移行は通常のスタンプ件数上限とは別に実行されます。'
      });
      if (confirmation.response !== 0) return null;
      const server = require('../server/index');
      await server.ready;
      return await server.importStampCastBackup(backup, progress => {
        if (!event.sender.isDestroyed()) event.sender.send('stamp-cast-import-progress', progress);
      });
    } finally {
      importingStampCast = false;
    }
  });

  ipcMain.handle('tab-feature-set', async (event, key, enabled) => {
    if (!isMain(event)) throw Error('PC本体の管理画面だけで使用できます');
    const server = require('../server/index');
    await server.ready;
    const features = await server.setTabFeature(key, enabled);
    if (key === 'vcast') overlayManager.sendToOverlay('vcast-config', server.getVcastConfig());
    return features;
  });
  require('./reply-pet-handlers').registerReplyPet({ipcMain,isMain,isAppSender,mainWindow,overlayManager});
  require('./reply-slot-handlers').registerReplySlot({ipcMain,isMain,isAppSender,mainWindow,overlayManager});
  require('./reply-lottery-handlers').registerReplyLottery({ipcMain,isMain,isAppSender,mainWindow,overlayManager});
  const isIndicator = event => isAppSender(event) && overlayManager.isIndicator?.(event.sender) &&
    new URL(event.senderFrame.url).pathname.endsWith('/indicator.html');
  const isDisplay = event => isAppSender(event) && overlayManager.isDisplay?.(event.sender) &&
    new URL(event.senderFrame.url).pathname.endsWith('/overlay.html');
  require('./listener-poll-handlers').registerListenerPoll({ipcMain,isMain,isDisplay,isAppSender,mainWindow,overlayManager});
  require('./participation-handlers').registerParticipation({ipcMain,isMain,isIndicator,isDisplay,isAppSender,mainWindow,overlayManager});
  require('./video-request-handlers').registerVideoRequest({ipcMain,isMain,isIndicator,isDisplay,mainWindow,overlayManager});
  require('./indicator-handlers').registerIndicatorControls({ipcMain,isIndicator,isDisplay,overlayManager,settings,settingsDir});
  require('./topic-gacha-handlers').registerTopicGacha({ipcMain,isMain,isIndicator,isDisplay,isAppSender,mainWindow,overlayManager});
  require('./break-notice-handlers').registerBreakNotice({ipcMain,isMain,isAppSender,mainWindow,overlayManager});
  require('./expedition-handlers').registerExpedition({ipcMain,isMain,isAppSender,mainWindow,overlayManager});
  require('./overlay-games-handlers').registerOverlayGames({ipcMain,isMain,isAppSender,mainWindow,overlayManager});
  drawing = require('./drawing-handlers').registerDrawing({ipcMain,isMain,isAppSender,mainWindow,overlayManager,openPath:value=>shell.openPath(value),recordStamp:payload=>stampMonitor.record(payload)});
  require('./vcast-control-handlers').registerVcastControl({ipcMain,isMain,isAppSender,mainWindow,overlayManager});

  const readingSignal = require('./vcast-reading-signal').registerReadingSignal({
    ipcMain, isReader:isResHost,
    isOwner:event=>resWindow.getWindow()?isResWindow(event):isMain(event), isAppSender,
    send:payload=>{
      const main=mainWindow.getMainWindow();
      if(main && !main.isDestroyed())main.webContents.send('vcast-reading-state',payload);
      overlayManager.sendToOverlay('vcast-reading-state',payload);
    }
  });
  registerBbsHandlers(isResHost, (event) => resWindow.getWindow() ? isResWindow(event) : isMain(event), {
    onReplies: batch => require('../server/index').observeGameReplies(batch)
  });
  for (const [channel, action] of [
    ['lan-monitor-info', () => lanMonitor.info()],
    ['lan-monitor-start', (address) => lanMonitor.start(address)],
    ['lan-monitor-stop', async () => { await lanMonitor.stop(); return lanMonitor.info(); }]
  ]) ipcMain.handle(channel, (event, ...args) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    return action(...args);
  });
  stampMonitor.registerHandlers(() => mainWindow.getMainWindow(), isMain);

  // レス欄の別窓：メイン画面から開き、別窓から閉じる（閉じたらメイン画面のレス欄に戻す）
  resWindow.setOnClosed(() => {
    const main = mainWindow.getMainWindow();
    if (main && !main.isDestroyed()) main.webContents.send('res-window-closed');
  });
  ipcMain.handle('res-window-open', (event) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    readingSignal.clear();
    resWindow.open();
    return true;
  });
  ipcMain.handle('res-window-close', (event) => {
    if (!isResWindow(event)) throw new Error('許可されていない画面です');
    readingSignal.clear();
    resWindow.close();
    return true;
  });
  registerPrefsHandlers(settingsDir(), isAppSender);
  registerStreamHandlers(isResHost, resHost);
  // ===== メインウィンドウ制御 =====
  
  onApp('minimize-window', () => {
    mainWindow.minimizeWindow();
  });
  
  onApp('maximize-window', () => {
    mainWindow.toggleMaximizeWindow();
  });
  
  onApp('close-window', () => {
    mainWindow.closeWindow();
  });
  
  // ===== オーバーレイ =====
  
  onApp('open-overlay', () => {
    overlayManager.openOverlay();
  });
  
  onApp('overlay-click-through', (event, enabled) => {
    overlayManager.setClickThrough(enabled);
  });
  
  onApp('overlay-resize', (event, width, height) => {
    overlayManager.resizeOverlay(width, height);
  });

  ipcMain.handle('indicator-resize', (event, width, height, barWidth, barHeight) => {
    if (!isIndicator(event)) throw Error('インジケーターだけで使用できます');
    return overlayManager.resizeIndicator(width, height, barWidth, barHeight);
  });
  
  onApp('feature-toggled', (event, feature, enabled) => {
    overlayManager.sendToOverlay('feature-toggled', feature, enabled);
  });
  // ★ スタンプ転送
  onApp('stamp-send', (event, payload) => {
    if (!isMain(event)) return;
    stampMonitor.record(payload);
    overlayManager.sendToOverlay('stamp-receive', payload);
  });
  // スタンプサイズ変更（メインウインドウ → オーバーレイ）
  onApp('stamp-scale', (event, value) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return;

    overlayManager.sendToOverlay('stamp-scale', {
      scale: num
    });
  });

    // ★ 音量設定をオーバーレイに送信
  onApp('send-video-volume', (event, payload) => {
    overlayManager.sendToOverlay('video-volume', payload);
  });

  // ★ 音量均一化設定をオーバーレイに送信
  onApp('send-video-normalize', (event, payload) => {
    overlayManager.sendToOverlay('video-normalize', payload);
  });

  // ★ ラウドネスマップをオーバーレイに送信
  onApp('send-stamp-loudness', (event, payload) => {
    overlayManager.sendToOverlay('stamp-loudness', payload);
  });
  
  // ★ 表示時間設定をオーバーレイに送信
  onApp('send-stamp-duration', (event, payload) => {
    overlayManager.sendToOverlay('stamp-duration', payload);
  });
  
  // ★ 着信音設定をオーバーレイに送信
  onApp('send-stamp-sound', (event, payload) => {
    overlayManager.sendToOverlay('stamp-sound', payload);
  });

  // ★ 動画スタンプ連打防止設定をオーバーレイに送信
  onApp('send-video-anti-spam', (event, payload) => {
    overlayManager.sendToOverlay('video-anti-spam', payload);
  });

  // ★ おひねり通知をオーバーレイに送信
  onApp('ohinerimaki-bell', (event, payload) => {
    overlayManager.sendToOverlay('ohinerimaki-bell', payload);
  });

  onApp('ohinerimaki-deleted', (event, payload) => {
    overlayManager.sendToOverlay('ohinerimaki-deleted', payload);
  });

  onApp('ohinerimaki-volume', (event, payload) => {
    overlayManager.sendToOverlay('ohinerimaki-volume', payload);
  });

  onApp('vcast-config', (event, payload) => {
    overlayManager.sendToOverlay('vcast-config', payload);
  });

  onApp('vcast-reaction', (event, payload) => {
    overlayManager.sendToOverlay('vcast-reaction', payload);
  });

  onApp('vcast-state', (event, payload) => {
    overlayManager.sendToOverlay('vcast-state', payload);
  });
}

// お絵かきの受け取りを始める（アプリの起動時だけ。テストでは呼ばない）。
function startDrawing() { return drawing?.start(); }

module.exports = { registerIpcHandlers, startDrawing };

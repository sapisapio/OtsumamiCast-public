/**
 * OtsumamiCast - メインサーバー
 * 
 * Express + WebSocket + UPnP を統合したサーバー
 * 開発環境: npm run dev:server
 * ビルド環境: Electronから自動起動
 */

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs').promises;

// 自作モジュール
const UPnPManager = require('./upnp');
const WebSocketManager = require('./websocket');
const StampHandler = require('./stamp-handler');
const { DrawingHistory } = require('./drawing-history');
const StampManager = require('./stamp-manager');
const StampConfig = require('./stamp-config');
const ProfileConfig = require('./profile-config');
const OhinerimakiConfig = require('./ohinerimaki-config');
const VcastConfig = require('./vcast-config');
const { VcastState } = require('./vcast-state');
const imageStore = require('./image-store');
const { cleanupStaleTempFiles } = require('./json-store');
const setupRoutes = require('./routes');

// 設定
const CONFIG = require('../config/default');
const appSettings = require('../config/app-settings');
const appSettingsDir = process.env.OTS_USER_DATA || path.dirname(CONFIG.SERVER.PROFILE_CONFIG_PATH);
const { lanMonitor } = require('./lan-monitor');

// ===== サーバー初期化 =====
const app = express();
// 応答に「express で動いている」と書かない
app.disable('x-powered-by');
// 表の入口：リスナーが外から繋ぐ（ルーターで開放するポート）
const server = http.createServer(app);
// 自分用の入口：配信者の画面だけが使う。このPCの中（127.0.0.1）からしか繋がらない
const localServer = http.createServer(app);
// 表の入口は外から誰でも繋がるので、同時に開ける接続の数と、要求を送りきるまでの時間に上限を付ける
// （繋ぐだけ繋いで何も送らない接続で、待ち受けを埋められないように）
server.maxConnections = 600;
server.headersTimeout = 15000;
server.requestTimeout = 30000;
// 表の入口から来た要求は、リスナーが使うものだけに絞る（ほかの何よりも先に通す）
app.use(require('./public-gate').publicGate(server));

// ★ P1セキュリティ: グローバルな express.json({limit:'150mb'}) を廃止。
// 従来は認可（/api ローカル限定ゲート）より前に全ルートへ適用されており、
// リモートから POST /api/* へ巨大 JSON を流されるだけで 403 到達前に
// メモリを消費する DoS 経路があった。ボディ解析は routes.js 内で
// /api のゲート通過後にのみ行う（app.use('/api', express.json(...))）。
// /api 以外のルートで req.body を消費する処理は無いことを grep で確認済み。


// ===== モジュール初期化 =====
const upnpManager = new UPnPManager({
  publicPort: CONFIG.UPNP.PUBLIC_PORT,
  privatePort: CONFIG.UPNP.PRIVATE_PORT,
  ttl: CONFIG.UPNP.TTL,
  description: CONFIG.UPNP.DESCRIPTION,
  // ★ M2対策 (2026-10-26): statePath を配線する（従来は未設定で
  // initialize()/persistState() が全 no-op の安全装置死蔵状態だった）。
  // 開放に成功したことがある状態 (hasOpened) が userData に残り、
  // フラッシュ中の強制終了などで close 漏れした TTL=0 のルーター側
  // マッピングを、次回起動時に回収する。
  statePath: path.join(path.dirname(CONFIG.SERVER.STAMP_CONFIG_PATH), 'upnp-state.json')
});
const stampHandler = new StampHandler(CONFIG.SERVER.STAMP_DIR, {
  thumbSize: CONFIG.CLIENT.STAMP_THUMB_SIZE
});
const stampConfig = new StampConfig(CONFIG.SERVER.STAMP_CONFIG_PATH);
const profileConfig = new ProfileConfig(CONFIG.SERVER.PROFILE_CONFIG_PATH);
const stampManager = new StampManager(CONFIG.SERVER.STAMP_LIST_PATH, stampConfig);
const ohinerimakiConfig = new OhinerimakiConfig(
  CONFIG.SERVER.OHINERIMAKI_CONFIG_PATH,
  CONFIG.SERVER.OHINERIMAKI_NOTIFICATIONS_PATH
);
const vcastConfig = new VcastConfig(CONFIG.SERVER.VCAST_CONFIG_PATH, {
  enabledFromFeature: () => profileConfig.isVcastEnabled(vcastConfig.legacyEnabled)
});
const vcastState = new VcastState(
  CONFIG.SERVER.VCAST_STATE_PATH,
  CONFIG.SERVER.VCAST_SECRET_PATH
);
const trialFeatures = new (require('./trial-features').TrialFeatures)();
const overlayGames = new (require('./overlay-games').OverlayGames)();
const drumDraw = new (require('./drum-draw').DrumDraw)();

function applyTabFeatures(features) {
  wsManager.topicGacha.setEnabled(features?.topics === true);
  wsManager.videoRequest.setEnabled(features?.otsumami !== false);
  wsManager.matching.setEnabled(features?.matching !== false);
  wsManager.listenerPoll.setEnabled(features?.poll !== false);
  drumDraw.setEnabled(features?.drum !== false);
}
const wsManager = new WebSocketManager(
  server,
  stampHandler,
  stampManager,
  stampConfig,
  profileConfig,
  ohinerimakiConfig,
  vcastConfig,
  vcastState
);
wsManager.attach(localServer, 'local');
const drawingHistory = new DrawingHistory(wsManager.drawing, path.join(
  process.env.OTS_USER_DATA || path.join(__dirname, '..', 'dev-data', 'settings'), 'drawing-history'
));
// 全体お絵かきとお絵かきスタンプの許可は、配信者が前に選んだ状態を次の配信でも使う。
if (process.env.OTS_USER_DATA) {
  const directory = process.env.OTS_USER_DATA;
  wsManager.drawing.remember(appSettings.readSettings(directory).drawingAllowed,
    wanted => appSettings.scheduleSettings(directory, { drawingAllowed: wanted }));
}
// 届いたお絵かきスタンプの画像。自分用の入口だけで見せる（表の入口は public-gate が閉じている）。
function sendDrawingStamp(req, res) {
  let file;
  try { file = drawingHistory.stampFile(req.params[0]); } catch { return res.sendStatus(404); }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(file, error => { if (error && !res.headersSent) res.sendStatus(404); });
}
app.get(/^\/drawing-stamps\/(\d{13}-[a-f0-9]{64})\.png$/, sendDrawingStamp);
lanMonitor.sendDrawingStamp = sendDrawingStamp;

// ★ ④: スタンプ設定の保存 → 接続中クライアントへの再配信を配線する。
// 従来 stamp-config は join 時しか送られず、接続中の viewer は再接続まで
// 旧設定を持続した。save() の onChange フック（単一チョークポイント）で
// 全変更経路をカバーし、短時間の連続保存（カテゴリ一括など）は
// デバウンスして1回にまとめる。起動時マイグレーション保存は接続数0なので無害。
let stampConfigBroadcastTimer = null;
stampConfig.onChange = () => {
  if (stampConfigBroadcastTimer) clearTimeout(stampConfigBroadcastTimer);
  stampConfigBroadcastTimer = setTimeout(() => {
    stampConfigBroadcastTimer = null;
    try {
      wsManager.broadcastStampConfig();
    } catch (error) {
      console.error('[CONFIG-BROADCAST] 配信に失敗:', error);
    }
  }, 300);
};

// ===== 起動処理 =====
async function startServer() {
  try {
    console.log('[SERVER] サーバー起動処理開始...');
    console.log('[SERVER] スタンプディレクトリ:', CONFIG.SERVER.STAMP_DIR);
    console.log('[SERVER] スタンプリスト:', CONFIG.SERVER.STAMP_LIST_PATH);
    console.log('[SERVER] スタンプ設定:', CONFIG.SERVER.STAMP_CONFIG_PATH);
    console.log('[SERVER] プロフィール設定:', CONFIG.SERVER.PROFILE_CONFIG_PATH);
    console.log('[SERVER] おひねり設定:', ohinerimakiConfig.configPath);
    console.log('[SERVER] Vcast設定:', CONFIG.SERVER.VCAST_CONFIG_PATH);

    // スタンプディレクトリ初期化
    await stampHandler.initialize();

    // ★ P2掃除: 前回までの rename 失敗残骸（*.json.<pid>.<n>.tmp 等）を削除。
    // 読み込み開始前に走るため、今回の起動が古い残骸を拾うことはない。
    try {
      const path = require('path');
      const tempDirs = new Set([
        path.dirname(CONFIG.SERVER.STAMP_LIST_PATH),
        path.dirname(CONFIG.SERVER.STAMP_CONFIG_PATH),
        path.dirname(CONFIG.SERVER.PROFILE_CONFIG_PATH),
        path.dirname(CONFIG.SERVER.OHINERIMAKI_CONFIG_PATH),
        path.dirname(CONFIG.SERVER.VCAST_CONFIG_PATH),
        path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),
        CONFIG.SERVER.IMAGE_DIR
      ]);
      for (const dir of tempDirs) {
        await cleanupStaleTempFiles(dir);
      }
    } catch (tempGcError) {
      console.error('[TEMP-GC] 一時ファイル掃除に失敗（起動は継続）:', tempGcError);
    }

    await upnpManager.initialize();

    // スタンプ設定を読み込み
    await stampConfig.initialize();
    
    // プロフィール設定を読み込み
    await profileConfig.initialize();

    // スタンプリスト読み込み
    await stampManager.initialize();
    await ohinerimakiConfig.initialize();
    await vcastConfig.initialize();
    try {
      await profileConfig.migrateVcastFeature(vcastConfig.legacyEnabled);
    } catch (error) {
      console.error('[Vcast] 機能設定の移行を保存できませんでした:', error);
    }
    await vcastState.initialize();
    await wsManager.replyPet.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'reply-pet-state.json'));
    await wsManager.replyLottery.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'reply-lottery-config.json'));
    // お試し機能（初期オフ）。アンケートはオンのときだけ受け付ける
    await overlayGames.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'overlay-games.json'));
    await trialFeatures.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'trial-features.json'));
    await wsManager.listenerPoll.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'listener-poll.json'));
    await wsManager.topicGacha.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'topic-gacha.json'));
    await wsManager.breakNotice.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'break-notice.json'));
    await wsManager.videoRequest.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'video-request.json'));
    wsManager.expedition.heroImage=()=>vcastConfig.getAll()?.avatarImage;
    await wsManager.expedition.initialize(path.join(path.dirname(CONFIG.SERVER.VCAST_STATE_PATH),'expedition.json'));
    try {
      await profileConfig.migrateTopicFeature(trialFeatures.legacyTopicsEnabled);
    } catch (error) {
      console.error('[話題] 機能設定の移行を保存できませんでした:', error);
    }
    drumDraw.restoreDisplayPreference(appSettings.readSettings(appSettingsDir).drumShowOnStream === true);
    applyTabFeatures(profileConfig.getPublic().features);
    wsManager.expedition.setEnabled(trialFeatures.isEnabled('expedition'));
    wsManager.breakNotice.setEnabled(trialFeatures.isEnabled('notice'));
    trialFeatures.onChange((id,value)=>{if(id==='expedition')wsManager.expedition.setEnabled(value);if(id==='notice')wsManager.breakNotice.setEnabled(value);});

    // ★ P1: 孤立スタンプファイルの検出（デフォルトは dry-run、削除しない）。
    // 環境変数 OTS_STAMP_GC=1 で起動時に実削除する。
    // stamp-list.json が破損退避された直後の起動では、参照集合が空になり
    // 全ファイルが孤立誤認されるため必ずスキップする（安全装置）。
    try {
      if (process.env.OTS_STAMP_GC === '1' && !stampManager.lastLoadCorrupt) {
        const gc = await stampHandler.collectOrphanFiles(stampManager.getKnownFileSet(), true);
        console.log(`[STAMP-GC] 孤立本体 ${gc.deletedFiles}件 / 孤立サムネ ${gc.deletedThumbs}件 を削除しました` +
          (gc.skipped.length ? `（ID規約外スキップ ${gc.skipped.length}件）` : ''));
      } else if (!stampManager.lastLoadCorrupt) {
        const gc = await stampHandler.collectOrphanFiles(stampManager.getKnownFileSet(), false);
        if (gc.orphanFiles.length || gc.orphanThumbs.length) {
          console.log(`[STAMP-GC] 孤立ファイル検出: 本体 ${gc.orphanFiles.length}件 / サムネ ${gc.orphanThumbs.length}件` +
            (gc.skipped.length ? ` / ID規約外 ${gc.skipped.length}件` : '') +
            '（dry-run: 削除するには OTS_STAMP_GC=1 で起動）');
        }
      }
    } catch (gcError) {
      console.error('[STAMP-GC] 孤立ファイル検出に失敗:', gcError);
    }

    // 画像保存ディレクトリを初期化
    await fs.mkdir(CONFIG.SERVER.IMAGE_DIR, { recursive: true });

    // プロフィール画像の移行（Base64 → ファイル）
    const profileData = profileConfig.getAll();
    const profilePhoto = profileData?.profile?.photo;
    if (imageStore.isImageDataUrl(profilePhoto)) try {
      const stored = await imageStore.maybeStoreImage({
        value: profilePhoto,
        imageDir: CONFIG.SERVER.IMAGE_DIR,
        publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
        baseName: 'profile-photo',
        maxBytes: 500 * 1024
      });
      if (stored.updated) {
        profileData.profile.photo = stored.value;
        await profileConfig.save();
      }
    } catch (error) {
      // 古い形の画像が読めなくても、起動は止めない（画像は残したまま）
      console.error('[SERVER] プロフィール画像をファイルへ移せませんでした:', error.message);
    }

    // Vcastアバター画像の移行（Base64 → ファイル）
    const vcastData = vcastConfig.getAll();
    const vcastAvatar = vcastData?.avatarImage;
    if (imageStore.isImageDataUrl(vcastAvatar)) try {
      const stored = await imageStore.maybeStoreImage({
        value: vcastAvatar,
        imageDir: CONFIG.SERVER.IMAGE_DIR,
        publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
        baseName: 'vcast-avatar',
        maxBytes: 100 * 1024 * 1024
      });
      if (stored.updated) {
        vcastData.avatarImage = stored.value;
        await vcastConfig.save();
      }
    } catch (error) {
      console.error('[SERVER] Vcast の画像をファイルへ移せませんでした:', error.message);
    }

    // APIルート設定
    setupRoutes(
      app,
      upnpManager,
      stampHandler,
      stampManager,
      stampConfig,
      profileConfig,
      ohinerimakiConfig,
      vcastConfig,
      vcastState,
      wsManager
    );
    // 最後の受け口：失敗の中身（スタックやフォルダの場所）を返さず、状態の番号だけを返す
    app.use(require('./public-safety').errorHandler);

    // サーバー起動
await new Promise((resolve, reject) => {
server.once('error', reject);
server.listen(CONFIG.SERVER.PORT, CONFIG.SERVER.HOST, () => {
  server.removeListener('error', reject);
  resolve();
  console.log('');
  console.log('='.repeat(50));
  console.log('🎉 OtsumamiCast サーバー起動');
  console.log('='.repeat(50));
  console.log(`📡 ポート: ${CONFIG.SERVER.PORT}`);
  console.log(`🌐 IPv4: http://0.0.0.0:${CONFIG.SERVER.PORT}`);
  console.log(`🌐 ネットワーク: http://192.168.1.50:${CONFIG.SERVER.PORT}`);
  console.log(`🌐 ローカル: http://localhost:${CONFIG.SERVER.PORT}`);
  console.log(`📁 スタンプフォルダ: ${CONFIG.SERVER.STAMP_DIR}`);
  console.log(`📄 スタンプリスト: ${CONFIG.SERVER.STAMP_LIST_PATH}`);
  console.log(`⚙️  スタンプ設定: ${CONFIG.SERVER.STAMP_CONFIG_PATH}`);
  console.log(`🔧 環境: ${CONFIG.SERVER.NODE_ENV}`);
  console.log('='.repeat(50));
  console.log('');
});
});

    // 自分用の入口。表の入口の次の番号を使い、ふさがっていれば空いている番号を使う
    // （設定は app-settings.json に置いてあるので、番号が変わっても画面の設定は消えない）
    const listenLocal = (port) => new Promise((resolve, reject) => {
      localServer.once('error', reject);
      localServer.listen(port, '127.0.0.1', () => {
        localServer.removeListener('error', reject);
        resolve(localServer.address().port);
      });
    });
    const preferred = CONFIG.SERVER.PORT < 65535 ? CONFIG.SERVER.PORT + 1 : 0;
    let localPort;
    try { localPort = await listenLocal(preferred); } catch { localPort = await listenLocal(0); }
    process.env.OTS_LOCAL_PORT = String(localPort);
    wsManager.hasLocalEntrance = true;
    console.log(`🔒 自分用の入口: http://127.0.0.1:${localPort}（このPCからのみ）`);
  } catch (error) {
    console.error('❌ サーバー起動エラー:', error);
    console.error('スタック:', error.stack);
    throw error;
  }
}

let shutdownPromise;
function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    await lanMonitor.stop();
    wsManager.close();
    server.close();
    localServer.close();
    // 先に保存しきる（ルーターの返事待ちで保存が遅れたり、待ちきれずに終わったりしないように）
    const results = await Promise.allSettled([drawingHistory.close(), wsManager.replyPet.flush(), wsManager.expedition.flush(), wsManager.listenerPoll.save(), stampManager.flushSave(), stampConfig.save(), profileConfig.save(), ohinerimakiConfig.saveConfig(), vcastConfig.save(), vcastState.saveState()]);
    // どれかの保存に失敗しても、ほかの保存とポートの後片付けを最後まで行う。
    await upnpManager.cleanup();
    const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (errors.length) throw new AggregateError(errors, '終了時に保存できない設定がありました');
  })();
  return shutdownPromise;
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown().finally(() => process.exit(0)));
const ready = startServer();
if (require.main === module) ready.catch(error => { console.error(error); process.exit(1); });
module.exports = { ready, shutdown,
  getReplyPet: () => wsManager.replyPet.snapshot(),
  allowReplyPet: async value => {wsManager.replyPet.setAllowed(value);await wsManager.replyPet.flush();return wsManager.replyPet.snapshot();},
  renameReplyPet: async value => {wsManager.replyPet.setName(value);await wsManager.replyPet.flush();return wsManager.replyPet.snapshot();},
  saveReplyPet: async () => {await wsManager.replyPet.flush();return wsManager.replyPet.snapshot();},
  onReplyPet: callback => {wsManager.replyPet.on('event',callback);return ()=>wsManager.replyPet.off('event',callback);},
  getReplySlot: () => wsManager.replySlot.snapshot(),
  allowReplySlot: value => wsManager.replySlot.setAllowed(value),
  onReplySlot: callback => {wsManager.replySlot.on('event',callback);return ()=>wsManager.replySlot.off('event',callback);},
  getReplyLottery: () => wsManager.replyLottery.snapshot(),
  allowReplyLottery: value => wsManager.replyLottery.setAllowed(value),
  getReplyLotteryWeights: () => wsManager.replyLottery.getWeights(),
  setReplyLotteryWeights: value => wsManager.replyLottery.setWeights(value),
  getTrialFeatures: () => trialFeatures.list(),
  setTrialFeature: (id, value) => trialFeatures.set(id, value),
  getVcastConfig: () => vcastConfig.getAll(),
  setTabFeature: async (key, enabled) => {
    const features = await profileConfig.setFeature(key, enabled);
    applyTabFeatures(features);
    const message = { type: 'profile-config-updated', config: profileConfig.getPublic() };
    for (const [socket, client] of wsManager.clients) {
      if (client.role === 'viewer') wsManager.sendTo(socket, message);
    }
    return features;
  },
  getVideoRequest: () => wsManager.videoRequest.hostSnapshot(),
  getVideoRequestDisplay: () => wsManager.videoRequest.displaySnapshot(),
  getVideoRequestIndicator: () => wsManager.videoRequest.indicatorSnapshot(),
  videoRequestAction: (action, value) => wsManager.videoRequest.action(action, value),
  reportVideoRequest: event => wsManager.videoRequest.report(event),
  onVideoRequest: callback => {wsManager.videoRequest.on('changed',callback);return ()=>wsManager.videoRequest.off('changed',callback);},
  onVideoRequestProgress: callback => {wsManager.videoRequest.on('progress',callback);return ()=>wsManager.videoRequest.off('progress',callback);},
  getMatching: () => wsManager.matching.hostSnapshot(),
  getMatchingStream: () => wsManager.matching.streamSnapshot(),
  matchingAction: (action, data) => wsManager.matching.action(action, data),
  onMatching: callback => wsManager.matching.on('changed', callback),
  getDrumDraw: () => drumDraw.snapshot(),
  getDrumDrawStream: () => drumDraw.snapshot(true),
  prepareDrumDraw: options => drumDraw.prepare(options),
  showDrumDraw: (show, remember = true) => drumDraw.showOnDisplay(show, remember
    ? value => appSettings.writeSettings(appSettingsDir, { drumShowOnStream: value })
    : null),
  resizeDrumDraw: (width, height) => drumDraw.resize(width, height),
  onDrumDraw: callback => drumDraw.on('changed', callback),
  drumDrawAction: (action, number, value) => {
    if (!['start', 'choose', 'page', 'dismiss'].includes(action)) throw Error('抽選の操作が不正です');
    return drumDraw[action](number, value);
  },
  setListenerPollStreamResults: show => wsManager.listenerPoll.setStreamResults(show),
  setListenerPollStream: show => wsManager.listenerPoll.setStream(show),
  getListenerPoll: () => wsManager.listenerPoll.hostSnapshot(),
  getListenerPollStream: () => wsManager.listenerPoll.publicSnapshot({stream:true}),
  startListenerPoll: input => wsManager.listenerPoll.start(input),
  closeListenerPoll: () => wsManager.listenerPoll.close(),
  clearListenerPoll: () => wsManager.listenerPoll.clearCurrent(),
  deleteListenerPollHistory: id => wsManager.listenerPoll.deleteHistory(id),
  getTopicGacha: () => wsManager.topicGacha.hostSnapshot(),
  getTopicGachaStream: () => wsManager.topicGacha.publicSnapshot({stream:true}),
  topicGachaAction: (name, ...args) => {const g=wsManager.topicGacha;const actions={draw:()=>g.draw(),clear:()=>g.clear(),showOnStream:v=>g.setShowOnStream(v),category:(id,on)=>g.setCategory(id,on),hide:()=>g.hideCurrent(),restore:()=>g.restoreHidden(),avoidRepeats:v=>g.setAvoidRepeats(v),resetDrawn:()=>g.resetDrawn(),accepting:v=>g.setAccepting(v),useSubmission:id=>g.resolveSubmission(id,true),discardSubmission:id=>g.resolveSubmission(id,false),submissionIp:id=>g.submissionIp(id)};if(!Object.hasOwn(actions,name))throw Error('知らない操作です');return actions[name](...args);},
  getOverlayGames: () => overlayGames.snapshot(),
  setOverlayGame: (id, value) => overlayGames.set(id, value),
  resetOverlayGames: () => overlayGames.reset(),
  onOverlayGames: callback => {overlayGames.on('event',callback);return ()=>overlayGames.off('event',callback);},
  getExpedition: () => wsManager.expedition.hostSnapshot(),
  getExpeditionStream: () => wsManager.expedition.publicSnapshot(),
  expeditionAction: (name, ...args) => {const e=wsManager.expedition;const actions={member:(slot,id)=>e.setMember(slot,id),showLog:v=>e.setShowLog(v)};if(!Object.hasOwn(actions,name))throw Error('知らない操作です');return actions[name](...args);},
  onExpedition: callback => {wsManager.expedition.on('event',callback);return ()=>wsManager.expedition.off('event',callback);},
  getBreakNotice: () => wsManager.breakNotice.hostSnapshot(),
  getBreakNoticeStream: () => wsManager.breakNotice.publicSnapshot({stream:true}),
  breakNoticeAction: (name, ...args) => {const n=wsManager.breakNotice;const actions={show:(text,minutes)=>n.show(text,minutes),clear:()=>n.clear(),showOnStream:v=>n.setShowOnStream(v),add:t=>n.addPreset(t),remove:t=>n.removePreset(t)};if(!Object.hasOwn(actions,name))throw Error('知らない操作です');return actions[name](...args);},
  onBreakNotice: callback => {wsManager.breakNotice.on('event',callback);return ()=>wsManager.breakNotice.off('event',callback);},
  onTopicGacha: callback => {wsManager.topicGacha.on('event',callback);return ()=>wsManager.topicGacha.off('event',callback);},
  onListenerPoll: callback => {wsManager.listenerPoll.on('event',callback);return ()=>wsManager.listenerPoll.off('event',callback);},
  observeGameReplies: batch => {wsManager.replyLottery.observe(batch);wsManager.replySlot.observe(batch);wsManager.replyPet.observe(batch);wsManager.expedition.observe(batch);wsManager.videoRequest.observe(batch);},
  onReplyLottery: callback => {wsManager.replyLottery.on('event',callback);return ()=>wsManager.replyLottery.off('event',callback);},
  drawingHistory,
  getDrawing: () => wsManager.drawing.snapshot(),
  allowDrawing: value => wsManager.drawing.setAllowed(value),
  setDrawingMaxWatchers: value => wsManager.drawing.setMaxWatchers(value),
  allowDrawingStamps: value => wsManager.drawing.setStampsAllowed(value),
  clearDrawing: () => wsManager.drawing.clear(),
  onDrawing: callback => {wsManager.drawing.on('event',callback);return ()=>wsManager.drawing.off('event',callback);},
  onDrawingStamp: callback => {wsManager.drawing.on('stamp',callback);return ()=>wsManager.drawing.off('stamp',callback);},
  getListenerAvatars: () => wsManager.listenerAvatars.snapshot(),
  allowListenerAvatars: allowed => {
    if (allowed === true) throw Error('公開版では丸アバター参加を受け付けていません');
    return wsManager.listenerAvatars.setAllowed(allowed);
  },
  allowListenerAvatarCombat: allowed => wsManager.listenerAvatars.setCombatAllowed(allowed),
  clearListenerAvatars: () => wsManager.listenerAvatars.clear(),
  onListenerAvatars: callback => {wsManager.listenerAvatars.on('changed',callback);return ()=>wsManager.listenerAvatars.off('changed',callback);},
  getVcastControl: () => wsManager.vcastControl.snapshot(),
  allowVcastControl: allowed => {
    if (allowed === true) throw Error('公開版ではリスナーのVcast操作を受け付けていません');
    return wsManager.vcastControl.setAllowed(allowed);
  },
  revokeVcastControl: () => wsManager.vcastControl.revoke(),
  onVcastControl: callback => {wsManager.vcastControl.on('changed',callback);return ()=>wsManager.vcastControl.off('changed',callback);}, getAppStampList: () => wsManager.getAppStampList(),
  addStampFromApp: (kind, input) => wsManager.addStampFromApp(kind, input),
  importAppStampFolder: () => wsManager.importAppStampFolder(),
  importStampCastBackup: (backup, progress) => wsManager.importStampCastBackup(backup, progress) };

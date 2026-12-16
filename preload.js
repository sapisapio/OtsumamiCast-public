const { contextBridge, ipcRenderer } = require('electron');

// 画面の細かい設定（テーマなど）はファイルに保存する。読み込み前に一度だけ受け取っておき、
// 画面からは localStorage と同じように同期で読めるようにする（js/prefs.js が使う）
let prefs = {};
try { prefs = ipcRenderer.sendSync('prefs-get-all') || {}; } catch { prefs = {}; }

// sendToOverlay で送ってよい名前（ipc/handlers.js でオーバーレイへ中継するもの）
const OVERLAY_CHANNELS = new Set(['send-video-volume', 'send-video-normalize', 'send-stamp-loudness', 'send-stamp-duration',
  'send-stamp-sound', 'send-video-anti-spam', 'ohinerimaki-bell', 'ohinerimaki-deleted', 'ohinerimaki-volume',
  'vcast-config', 'vcast-reaction', 'vcast-state']);

contextBridge.exposeInMainWorld('electronAPI', {
  checkLatestRelease: () => ipcRenderer.invoke('check-latest-release'),
  replyPet: {
    getState: () => ipcRenderer.invoke('reply-pet-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('reply-pet',handler);return ()=>ipcRenderer.removeListener('reply-pet',handler);},
    allow: value => ipcRenderer.invoke('reply-pet-allow',value),
    rename: value => ipcRenderer.invoke('reply-pet-rename',value),
    save: () => ipcRenderer.invoke('reply-pet-save'),
  },
  replySlot: {
    getState: () => ipcRenderer.invoke('reply-slot-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('reply-slot',handler);return ()=>ipcRenderer.removeListener('reply-slot',handler);},
    allow: value => ipcRenderer.invoke('reply-slot-allow',value),
  },
  trialFeatures: {
    list: () => ipcRenderer.invoke('trial-features'),
    set: (id, value) => ipcRenderer.invoke('trial-feature-set', id, value),
  },
  overlayGames: {
    getState: () => ipcRenderer.invoke('overlay-games-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('overlay-games',handler);return ()=>ipcRenderer.removeListener('overlay-games',handler);},
    set: (id, value) => ipcRenderer.invoke('overlay-games-set', id, value),
    reset: () => ipcRenderer.invoke('overlay-games-reset'),
  },
  expedition: {
    getState: () => ipcRenderer.invoke('expedition-state'),
    action: (name, ...args) => ipcRenderer.invoke('expedition-action', name, ...args),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('expedition',handler);return ()=>ipcRenderer.removeListener('expedition',handler);},
  },
  breakNotice: {
    getState: () => ipcRenderer.invoke('break-notice-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('break-notice',handler);return ()=>ipcRenderer.removeListener('break-notice',handler);},
    action: (name, ...args) => ipcRenderer.invoke('break-notice-action', name, ...args),
  },
  topicGacha: {
    getState: () => ipcRenderer.invoke('topic-gacha-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('topic-gacha',handler);return ()=>ipcRenderer.removeListener('topic-gacha',handler);},
    action: (name, ...args) => ipcRenderer.invoke('topic-gacha-action', name, ...args),
  },
  setTabFeature: (key, enabled) => ipcRenderer.invoke('tab-feature-set', key, enabled),
  videoRequest: {
    getState: () => ipcRenderer.invoke('video-request-state'),
    action: (action, value) => ipcRenderer.invoke('video-request-action', action, value),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('video-request',handler);return ()=>ipcRenderer.removeListener('video-request',handler);},
    onProgress: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('video-request-progress',handler);return ()=>ipcRenderer.removeListener('video-request-progress',handler);},
  },
  matching: {
    getState: () => ipcRenderer.invoke('matching-state'),
    action: (action, value) => ipcRenderer.invoke('matching-action', action, value),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('matching',handler);return ()=>ipcRenderer.removeListener('matching',handler);},
  },
  drumDraw: {
    getState: () => ipcRenderer.invoke('drum-draw-state'),
    prepare: options => ipcRenderer.invoke('drum-draw-prepare', options),
    action: (action, number, value) => ipcRenderer.invoke('drum-draw-action', action, number, value),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('drum-draw-state',handler);return ()=>ipcRenderer.removeListener('drum-draw-state',handler);},
    show: value => ipcRenderer.invoke('drum-draw-show', value),
  },
  listenerPoll: {
    show: value => ipcRenderer.invoke('listener-poll-show', value),
    showStreamResults: value => ipcRenderer.invoke('listener-poll-stream-results', value),
    getState: () => ipcRenderer.invoke('listener-poll-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('listener-poll',handler);return ()=>ipcRenderer.removeListener('listener-poll',handler);},
    start: input => ipcRenderer.invoke('listener-poll-start', input),
    close: () => ipcRenderer.invoke('listener-poll-close'),
    clear: () => ipcRenderer.invoke('listener-poll-clear'),
    deleteHistory: id => ipcRenderer.invoke('listener-poll-delete-history', id),
  },
  replyLottery: {
    getState: () => ipcRenderer.invoke('reply-lottery-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('reply-lottery',handler);return ()=>ipcRenderer.removeListener('reply-lottery',handler);},
    allow: value => ipcRenderer.invoke('reply-lottery-allow',value),
    getWeights: () => ipcRenderer.invoke('reply-lottery-weights'),
    setWeights: value => ipcRenderer.invoke('reply-lottery-set-weights',value),
  },
  drawing: {
    getState: () => ipcRenderer.invoke('drawing-state'),
    allow: value => ipcRenderer.invoke('drawing-allow',value),
    setMaxWatchers: value => ipcRenderer.invoke('drawing-max-watchers',value),
    allowStamps: value => ipcRenderer.invoke('drawing-stamps-allow',value),
    clear: () => ipcRenderer.invoke('drawing-clear'),
    capture: () => ipcRenderer.invoke('drawing-history-capture'),
    list: type => ipcRenderer.invoke('drawing-history-list', type),
    preview: (type, id) => ipcRenderer.invoke('drawing-history-preview', type, id),
    save: id => ipcRenderer.invoke('drawing-history-save', id),
    openFolder: () => ipcRenderer.invoke('drawing-history-folder'),
    onHistoryChanged: callback => {
      const handler = (_event, value) => callback(value);
      ipcRenderer.on('drawing-history-changed', handler);
      return () => ipcRenderer.removeListener('drawing-history-changed', handler);
    },
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('drawing-event',handler);return ()=>ipcRenderer.removeListener('drawing-event',handler);}
  },
  listenerAvatars: {
    getState: () => ipcRenderer.invoke('listener-avatars-state'),
    onChanged: callback => {
      const handler=(event,state)=>callback(state);
      ipcRenderer.on('listener-avatars-state',handler);
      return ()=>ipcRenderer.removeListener('listener-avatars-state',handler);
    },
    allow: allowed => ipcRenderer.invoke('listener-avatars-allow',allowed),
    clear: () => ipcRenderer.invoke('listener-avatars-clear'),
    combat: allowed => ipcRenderer.invoke('listener-avatars-combat',allowed),
  },

  vcastControl: {
    getState: () => ipcRenderer.invoke('vcast-control-state'),
    onChanged: callback => {
      const handler=(event,state)=>callback(state);
      ipcRenderer.on('vcast-control-state',handler);
      return ()=>ipcRenderer.removeListener('vcast-control-state',handler);
    },
    allow: allowed => ipcRenderer.invoke('vcast-control-allow',allowed),
    revoke: () => ipcRenderer.invoke('vcast-control-revoke'),
  },

  vcastReading: {
    getState: () => ipcRenderer.invoke('vcast-reading-state'),
    onChanged: callback => {
      const handler = (event, state) => callback(state);
      ipcRenderer.on('vcast-reading-state', handler);
      return () => ipcRenderer.removeListener('vcast-reading-state', handler);
    }
  },

  prefs: {
    get: (key) => (Object.prototype.hasOwnProperty.call(prefs, key) ? prefs[key] : null),
    set: (key, value) => {
      const text = value === null || value === undefined ? null : String(value);
      if (text === null) delete prefs[key];
      else prefs[key] = text;
      ipcRenderer.send('prefs-set', key, text);
    }
  },
  getServerPort: () => ipcRenderer.invoke('get-server-port'),
  saveServerPort: (port) => ipcRenderer.invoke('save-server-port', port),
  // 起動時にルーターのポートを自動で開けるか
  getUpnpAutoOpen: () => ipcRenderer.invoke('get-upnp-auto-open'),
  saveUpnpAutoOpen: (enabled) => ipcRenderer.invoke('save-upnp-auto-open', enabled),
  // レスビューワ（掲示板の取得はメインプロセスで行う）
  bbs: {
    open: (url) => ipcRenderer.invoke('bbs-open', url),
    update: () => ipcRenderer.invoke('bbs-update'),
    setCurrent: (value) => ipcRenderer.send('bbs-current', value),
    postThread: (input) => ipcRenderer.invoke('bbs-post-thread', input),
    setLive: (live) => ipcRenderer.invoke('bbs-live', live),
    close: () => ipcRenderer.invoke('bbs-close'),
    // jpnkn Fast で届いたレスと、接続の状態
    onPush: (callback) => ipcRenderer.on('bbs-push', (event, payload) => callback(payload)),
    onFastState: (callback) => ipcRenderer.on('bbs-fast-state', (event, payload) => callback(payload)),
    onSettingsError: (callback) => ipcRenderer.on('bbs-settings-error', (event, message) => callback(message)),
    onRecover: (callback) => ipcRenderer.on('bbs-recover', () => callback()),
    getSettings: () => ipcRenderer.invoke('res-viewer-settings'),
    saveSettings: (patch) => ipcRenderer.invoke('res-viewer-settings-save', patch),
    // VOICEVOX / AivisSpeech
    engineVoices: () => ipcRenderer.invoke('tts-voices'),
    synthesize: (request) => ipcRenderer.invoke('tts-synthesize', request),
    setReadingActive: active => ipcRenderer.send('vcast-reading-active', active)
  },
  // 同じLANのスマホへ、表示専用の画面を開く
  lanMonitor: {
    info: () => ipcRenderer.invoke('lan-monitor-info'),
    start: (address) => ipcRenderer.invoke('lan-monitor-start', address),
    stop: () => ipcRenderer.invoke('lan-monitor-stop')
  },
  // ホスト開始前も使える本体専用のスタンプ登録
  stampAdmin: {
    list: () => ipcRenderer.invoke('stamp-admin-list'),
    add: (kind, input) => ipcRenderer.invoke('stamp-admin-add', kind, input),
    importFolder: () => ipcRenderer.invoke('stamp-admin-import-folder'),
    importStampCast: () => ipcRenderer.invoke('stamp-admin-import-stamp-cast'),
    onStampCastProgress: callback => {
      const handler = (_event, progress) => callback(progress);
      ipcRenderer.on('stamp-cast-import-progress', handler);
      return () => ipcRenderer.removeListener('stamp-cast-import-progress', handler);
    }
  },
  // スタンプの確認（送信とは別の、表示専用の窓）
  stampMonitor: {
    getState: () => ipcRenderer.invoke('stamp-monitor-state'),
    onChanged: (callback) => {
      const listener = (event, state) => callback(state);
      ipcRenderer.on('stamp-monitor-changed', listener);
      return () => ipcRenderer.removeListener('stamp-monitor-changed', listener);
    },
    open: () => ipcRenderer.invoke('stamp-monitor-open'),
    setSize: (size) => ipcRenderer.invoke('stamp-monitor-size', size)
  },
  // レス欄の別窓
  resWindow: {
    open: () => ipcRenderer.invoke('res-window-open'),
    close: () => ipcRenderer.invoke('res-window-close'),
    onClosed: (callback) => ipcRenderer.on('res-window-closed', () => callback())
  },
  // 配信向けの窓（OBS で取り込む）とショートカットキー
  stream: {
    toggle: (kind, open) => ipcRenderer.invoke('stream-toggle', kind, open),
    openKinds: () => ipcRenderer.invoke('stream-open-kinds'),
    send: (kind, payload) => ipcRenderer.send('stream-send', kind, payload),
    onClosed: (callback) => ipcRenderer.on('stream-closed', (event, kind) => callback(kind)),
    onTimerAction: (callback) => ipcRenderer.on('stream-timer-action', (event, action) => callback(action)),
    applyHotkeys: (enabled, keys) => ipcRenderer.invoke('hotkeys-apply', enabled, keys),
    onHotkey: (callback) => ipcRenderer.on('hotkey', (event, action) => callback(action))
  },
  // 外部ブラウザで開く
  openExternal: (url) => {
    // TODO(security): 将来的にドメイン制限や確認ダイアログの導入を検討する
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        console.error('[Security] 不正なURLスキーム:', url);
        return Promise.reject(new Error('HTTP/HTTPSのみ許可'));
      }
    } catch (error) {
      console.error('[Security] URLパース失敗:', url);
      return Promise.reject(new Error('無効なURL'));
    }
    return ipcRenderer.invoke('open-external', url);
  },

  // メインウィンドウ制御
  minimizeWindow: () => {
    ipcRenderer.send('minimize-window');
  },
  maximizeWindow: () => {
    ipcRenderer.send('maximize-window');
  },
  closeWindow: () => {
    ipcRenderer.send('close-window');
  },

  // オーバーレイ制御
  openOverlay: () => {
    ipcRenderer.send('open-overlay');
  },

  // ★スタンプ送信★
  sendStamp: (payload) => {
    ipcRenderer.send('stamp-send', payload);
  },

  // ★ 追加: スタンプスケールの設定
  setStampScale: (value) => {
    ipcRenderer.send('stamp-scale', value);
  },
  
  // ★ オーバーレイに設定を送信（送り先は決まった名前だけ。ほかの通り道には送らせない）
  sendToOverlay: (channel, data) => {
    if (!OVERLAY_CHANNELS.has(channel)) return;
    ipcRenderer.send(channel, data);
  },
  
  // 汎用フラグ送信用（テーマなど）
  featureToggled: (feature, value) => {
    ipcRenderer.send('feature-toggled', feature, value);
  }
});

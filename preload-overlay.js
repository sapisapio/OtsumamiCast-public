const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  replyPet: {
    getState: () => ipcRenderer.invoke('reply-pet-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('reply-pet',handler);return ()=>ipcRenderer.removeListener('reply-pet',handler);},
  },
  replySlot: {
    getState: () => ipcRenderer.invoke('reply-slot-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('reply-slot',handler);return ()=>ipcRenderer.removeListener('reply-slot',handler);},
  },
  overlayGames: {
    getState: () => ipcRenderer.invoke('overlay-games-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('overlay-games',handler);return ()=>ipcRenderer.removeListener('overlay-games',handler);},
  },
  expedition: {
    getState: () => ipcRenderer.invoke('expedition-stream'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('expedition',handler);return ()=>ipcRenderer.removeListener('expedition',handler);},
  },
  breakNotice: {
    getState: () => ipcRenderer.invoke('break-notice-stream'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('break-notice',handler);return ()=>ipcRenderer.removeListener('break-notice',handler);},
  },
  topicGacha: {
    getState: () => ipcRenderer.invoke('topic-gacha-stream'),
    dismiss: () => ipcRenderer.invoke('topic-gacha-dismiss'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('topic-gacha',handler);return ()=>ipcRenderer.removeListener('topic-gacha',handler);},
  },
  drumDraw: {
    hideDisplay: () => ipcRenderer.invoke('drum-draw-hide-display'),
    getState: () => ipcRenderer.invoke('drum-draw-stream'),
    resize: (width, height) => ipcRenderer.invoke('drum-draw-resize', width, height),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('drum-draw-stream',handler);return ()=>ipcRenderer.removeListener('drum-draw-stream',handler);},
  },
  videoRequest: {
    // 表示部
    getDisplay: () => ipcRenderer.invoke('video-request-display'),
    onDisplay: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('video-request-display',handler);return ()=>ipcRenderer.removeListener('video-request-display',handler);},
    report: event => ipcRenderer.invoke('video-request-report', event),
    // インジケーター
    getIndicator: () => ipcRenderer.invoke('video-request-indicator'),
    onIndicator: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('video-request-indicator',handler);return ()=>ipcRenderer.removeListener('video-request-indicator',handler);},
    onProgress: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('video-request-progress',handler);return ()=>ipcRenderer.removeListener('video-request-progress',handler);},
    action: (action, value) => ipcRenderer.invoke('video-request-action', action, value),
  },
  matching: {
    hideDisplay: () => ipcRenderer.invoke('matching-hide-display'),
    getState: () => ipcRenderer.invoke('matching-stream'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('matching-stream',handler);return ()=>ipcRenderer.removeListener('matching-stream',handler);},
    getIndicator: () => ipcRenderer.invoke('matching-indicator'),
    onIndicator: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('matching-indicator',handler);return ()=>ipcRenderer.removeListener('matching-indicator',handler);},
  },
  listenerPoll: {
    hideDisplay: () => ipcRenderer.invoke('listener-poll-hide-display'),
    getState: () => ipcRenderer.invoke('listener-poll-stream'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('listener-poll',handler);return ()=>ipcRenderer.removeListener('listener-poll',handler);},
  },
  replyLottery: {
    getState: () => ipcRenderer.invoke('reply-lottery-state'),
    onChanged: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('reply-lottery',handler);return ()=>ipcRenderer.removeListener('reply-lottery',handler);},
  },
  onDrawingStamp: callback => {const handler=(event,value)=>callback(value);ipcRenderer.on('drawing-stamp',handler);return ()=>ipcRenderer.removeListener('drawing-stamp',handler);},
  listenerAvatars: {
    getState: () => ipcRenderer.invoke('listener-avatars-state'),
    onChanged: callback => {
      const handler=(event,state)=>callback(state);
      ipcRenderer.on('listener-avatars-state',handler);
      return ()=>ipcRenderer.removeListener('listener-avatars-state',handler);
    },
  },

  vcastControl: {
    getState: () => ipcRenderer.invoke('vcast-control-state'),
    onChanged: callback => {
      const handler=(event,state)=>callback(state);
      ipcRenderer.on('vcast-control-state',handler);
      return ()=>ipcRenderer.removeListener('vcast-control-state',handler);
    },
  },

  vcastReading: {
    getState: () => ipcRenderer.invoke('vcast-reading-state'),
    onChanged: callback => {
      const handler = (event, state) => callback(state);
      ipcRenderer.on('vcast-reading-state', handler);
      return () => ipcRenderer.removeListener('vcast-reading-state', handler);
    }
  },

  // インジケーター用
  indicator: {
    getState: () => ipcRenderer.invoke('indicator-controls-state'),
    set: (key, value) => ipcRenderer.invoke('indicator-controls-set', key, value),
    editDrawing: action => ipcRenderer.invoke('indicator-drawing-edit', action),
    onChanged: callback => ipcRenderer.on('indicator-controls', (event, state) => callback(state)),
    getTopics: () => ipcRenderer.invoke('topic-gacha-state'),
    topicAction: (action, id) => ipcRenderer.invoke('topic-gacha-action', action, id),
    onTopics: callback => ipcRenderer.on('indicator-topics', (event, state) => callback(state))
  },

  // オーバーレイ用
  getSharedDrawing: () => ipcRenderer.invoke('drawing-state'),
  onSharedDrawingAvailable: callback => ipcRenderer.on('indicator-shared-drawing', (event, value) => callback(value)),
  setOverlayHover: (target, active) => ipcRenderer.invoke('overlay-control-hover', target, active),
  onSharedDrawing: callback => ipcRenderer.on('overlay-shared-drawing', (event, value) => callback(value)),
  onDrawingEdit: callback => ipcRenderer.on('indicator-drawing-edit', (event, action) => callback(action)),
  onFeatureToggled: (callback) => ipcRenderer.on('feature-toggled', (event, feature, enabled) => callback(feature, enabled)),

 // ★ スタンプ受信
  onStamp: (callback) =>
    ipcRenderer.on('stamp-receive', (event, payload) => callback(payload)),
  // ★ 追加：スタンプサイズ変更イベント
  onStampScale: (callback) =>
    ipcRenderer.on('stamp-scale', (event, payload) => callback(payload)),  
     // ★ 音量設定受信
  onVideoVolume: (callback) =>
    ipcRenderer.on('video-volume', (event, payload) => callback(payload)),

  // ★ 音量均一化設定受信
  onVideoNormalize: (callback) =>
    ipcRenderer.on('video-normalize', (event, payload) => callback(payload)),

  // ★ ラウドネスマップ受信
  onStampLoudness: (callback) =>
    ipcRenderer.on('stamp-loudness', (event, payload) => callback(payload)),
  
  // ★ 表示時間設定受信
  onStampDuration: (callback) =>
    ipcRenderer.on('stamp-duration', (event, payload) => callback(payload)),
  
  // ★ 着信音設定受信
  onStampSound: (callback) =>
    ipcRenderer.on('stamp-sound', (event, payload) => callback(payload)),

  // ★ 動画スタンプ連打防止設定受信
  onVideoAntiSpam: (callback) =>
    ipcRenderer.on('video-anti-spam', (event, payload) => callback(payload)),

  // ★ おひねり通知受信
  onOhinerimakiBell: (callback) =>
    ipcRenderer.on('ohinerimaki-bell', (event, payload) => callback(payload)),
  onOhinerimakiDeleted: (callback) =>
    ipcRenderer.on('ohinerimaki-deleted', (event, payload) => callback(payload)),
  onOhinerimakiVolume: (callback) =>
    ipcRenderer.on('ohinerimaki-volume', (event, payload) => callback(payload)),

  onVcastConfig: (callback) =>
    ipcRenderer.on('vcast-config', (event, payload) => callback(payload)),
  onVcastReaction: (callback) =>
    ipcRenderer.on('vcast-reaction', (event, payload) => callback(payload)),
  onVcastState: (callback) =>
    ipcRenderer.on('vcast-state', (event, payload) => callback(payload)),
  
  // 共通
  setClickThrough: (enabled) => ipcRenderer.send('overlay-click-through', enabled),
  resizeOverlay: (width, height) => ipcRenderer.send('overlay-resize', width, height),
  resizeIndicator: (width, height, barWidth, barHeight) => ipcRenderer.invoke('indicator-resize', width, height, barWidth, barHeight)
});

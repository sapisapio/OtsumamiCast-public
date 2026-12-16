const { contextBridge, ipcRenderer } = require('electron');

// 配信向けの窓と、その操作窓
contextBridge.exposeInMainWorld('streamAPI', {
  onData: (callback) => ipcRenderer.on('stream-data', (event, payload) => callback(payload)),
  onBar: (callback) => ipcRenderer.on('stream-bar', (event, payload) => callback(payload)),
  barAction: (action) => ipcRenderer.send('stream-bar-action', action),
  // 操作窓の幅をボタンの合計に合わせる
  barResize: (width) => ipcRenderer.send('stream-bar-resize', width),
  // 窓がクリックされた（操作窓をその位置に出す / 消す）
  windowClicked: (point) => ipcRenderer.send('stream-window-click', point),
  // 操作窓を開いている間、窓の範囲を枠で示す
  onOutline: (callback) => ipcRenderer.on('stream-outline', (event, on) => callback(on)),
  // 描かれている部分の上にいる間だけクリックを受け取る
  setCapture: (capture) => ipcRenderer.send('stream-window-capture', capture)
});

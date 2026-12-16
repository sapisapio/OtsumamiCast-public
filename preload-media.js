// 動画スタンプの下ごしらえ用の見えない画面（media-worker.html）の preload。
// 仕事を受け取り、結果を返すことだけができる
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mediaWorker', {
  onJob: (callback) => ipcRenderer.on('media-job', (event, job) => callback(job)),
  done: (result) => ipcRenderer.send('media-result', result),
  ready: () => ipcRenderer.send('media-ready')
});

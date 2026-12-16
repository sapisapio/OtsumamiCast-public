// 確認用の別窓には、履歴の閲覧と最前面の切り替えだけを渡す。
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('stampMonitorAPI', {
  getState: () => ipcRenderer.invoke('stamp-monitor-state'),
  onChanged: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on('stamp-monitor-changed', listener);
    return () => ipcRenderer.removeListener('stamp-monitor-changed', listener);
  },
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('stamp-monitor-top', enabled)
});

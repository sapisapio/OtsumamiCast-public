// 動画リクエスト：本体とインジケーターが操作し、表示部が流して結果を知らせる
function registerVideoRequest({ ipcMain, isMain, isIndicator, isDisplay, mainWindow, overlayManager,
  getServer = () => require('../server/index') }) {
  let subscribed = false;
  const toMain = (channel, value) => {
    const main = mainWindow.getMainWindow();
    if (main && !main.isDestroyed()) main.webContents.send(channel, value);
  };
  async function ready() {
    const server = getServer();
    await server.ready;
    if (!subscribed) {
      subscribed = true;
      server.onVideoRequest(({ host, display, indicator }) => {
        toMain('video-request', host);
        overlayManager.sendToOverlay('video-request-display', display);
        overlayManager.sendToIndicator('video-request-indicator', indicator);
      });
      server.onVideoRequestProgress(progress => {
        toMain('video-request-progress', progress);
        overlayManager.sendToIndicator('video-request-progress', progress);
      });
    }
    return server;
  }
  function register(channel, permission, action) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!permission(event)) throw Error('許可されていない画面です');
      return action(await ready(), ...args);
    });
  }
  register('video-request-state', isMain, server => server.getVideoRequest());
  register('video-request-action', event => isMain(event) || isIndicator(event),
    (server, action, value) => server.videoRequestAction(action, value));
  register('video-request-indicator', isIndicator, server => server.getVideoRequestIndicator());
  register('video-request-display', isDisplay, server => server.getVideoRequestDisplay());
  register('video-request-report', isDisplay, (server, event) => { server.reportVideoRequest(event); });
}

module.exports = { registerVideoRequest };

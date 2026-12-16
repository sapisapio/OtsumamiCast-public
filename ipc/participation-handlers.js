function registerParticipation({ ipcMain, isMain, isIndicator, isDisplay, isAppSender, mainWindow, overlayManager,
  getServer = () => require('../server/index') }) {
  let subscribed = false;
  async function ready() {
    const server = getServer();
    await server.ready;
    if (!subscribed) {
      subscribed = true;
      server.onMatching(({ host, stream }) => {
        const main = mainWindow.getMainWindow();
        if (main && !main.isDestroyed()) main.webContents.send('matching', host);
        overlayManager.sendToOverlay('matching-stream', stream);
        overlayManager.sendToIndicator('matching-indicator', { revision: host.revision, current: host.current });
      });
      server.onDrumDraw(({ host, stream }) => {
        const main = mainWindow.getMainWindow();
        if (main && !main.isDestroyed()) main.webContents.send('drum-draw-state', host);
        overlayManager.sendToOverlay('drum-draw-stream', stream);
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
  register('matching-state', isMain, server => server.getMatching());
  register('matching-action', isMain, (server, action, data) => server.matchingAction(action, data));
  register('matching-stream', isAppSender, server => server.getMatchingStream());
  register('matching-hide-display', isDisplay, async server => {
    if (server.getMatchingStream().current) await server.matchingAction('show', false);
  });
  register('matching-indicator', isIndicator, server => {
    const { revision, current } = server.getMatching();
    return { revision, current };
  });
  register('drum-draw-state', isMain, server => server.getDrumDraw());
  register('drum-draw-stream', isDisplay, server => server.getDrumDrawStream());
  register('drum-draw-hide-display', isDisplay, server => {
    if (server.getDrumDrawStream().round) server.showDrumDraw(false, false);
  });
  register('drum-draw-resize', isDisplay, (server, width, height) => server.resizeDrumDraw(width, height));
  register('drum-draw-show', isMain, (server, show) => server.showDrumDraw(show));
  register('drum-draw-prepare', isMain, (server, options) => server.prepareDrumDraw(options));
  register('drum-draw-action', isMain, (server, action, number, value) => server.drumDrawAction(action, number, value));
}

module.exports = { registerParticipation };

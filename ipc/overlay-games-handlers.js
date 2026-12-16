// 配信の画面は読むだけ。置き方を変えるのは本体の管理画面だけ
function registerOverlayGames({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onOverlayGames(state=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('overlay-games',state);overlayManager.sendToOverlay('overlay-games',state);});}
    return server;
  }
  ipcMain.handle('overlay-games-state',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getOverlayGames();});
  ipcMain.handle('overlay-games-set',async(event,id,value)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).setOverlayGame(id,value);});
  ipcMain.handle('overlay-games-reset',async event=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).resetOverlayGames();});
}
module.exports={registerOverlayGames};

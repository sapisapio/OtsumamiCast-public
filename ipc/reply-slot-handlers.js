function registerReplySlot({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onReplySlot(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('reply-slot',event);overlayManager.sendToOverlay('reply-slot',event);});}
    return server;
  }
  ipcMain.handle('reply-slot-state',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getReplySlot();});
  ipcMain.handle('reply-slot-allow',async(event,value)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).allowReplySlot(value);});
}
module.exports={registerReplySlot};

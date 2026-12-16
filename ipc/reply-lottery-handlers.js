function registerReplyLottery({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onReplyLottery(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('reply-lottery',event);overlayManager.sendToOverlay('reply-lottery',event);});}
    return server;
  }
  ipcMain.handle('reply-lottery-state',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getReplyLottery();});
  ipcMain.handle('reply-lottery-weights',async event=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).getReplyLotteryWeights();});
  ipcMain.handle('reply-lottery-set-weights',async(event,value)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).setReplyLotteryWeights(value);});
  ipcMain.handle('reply-lottery-allow',async(event,value)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).allowReplyLottery(value);});
}
module.exports={registerReplyLottery};

// おつまみ遠征隊の受け口。仲間の入れ替えなどの操作は本体の画面だけ、配信の画面は見るだけ
function registerExpedition({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onExpedition(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('expedition',event.host);overlayManager.sendToOverlay('expedition',event.stream);});}
    return server;
  }
  ipcMain.handle('expedition-state',async event=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).getExpedition();});
  ipcMain.handle('expedition-action',async(event,name,...args)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');if(typeof name!=='string')throw Error('操作が不正です');return (await ready()).expeditionAction(name,...args.slice(0,2));});
  ipcMain.handle('expedition-stream',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getExpeditionStream();});
}
module.exports={registerExpedition};

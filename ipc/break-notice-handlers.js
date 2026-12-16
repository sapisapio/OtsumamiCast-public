// 休憩・お知らせの受け口。出す・消すは本体の画面だけ、配信の画面は見るだけ
function registerBreakNotice({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onBreakNotice(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('break-notice',event.host);overlayManager.sendToOverlay('break-notice',event.stream);});}
    return server;
  }
  ipcMain.handle('break-notice-state',async event=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return (await ready()).getBreakNotice();});
  ipcMain.handle('break-notice-action',async(event,name,...args)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');if(typeof name!=='string')throw Error('操作が不正です');return (await ready()).breakNoticeAction(name,...args.slice(0,2));});
  ipcMain.handle('break-notice-stream',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getBreakNoticeStream();});
}
module.exports={registerBreakNotice};

// 配信者画面は話題を管理し、配信表示では表示中の話題を下ろせる。
function registerTopicGacha({ipcMain,isMain,isIndicator=()=>false,isDisplay=()=>false,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onTopicGacha(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('topic-gacha',event.host);overlayManager.sendToIndicator?.('indicator-topics',event.host);if(event.stream)overlayManager.sendToOverlay('topic-gacha',event.stream);});}
    return server;
  }
  ipcMain.handle('topic-gacha-state',async event=>{if(!isMain(event)&&!isIndicator(event))throw Error('配信者の管理画面だけで使用できます');return (await ready()).getTopicGacha();});
  ipcMain.handle('topic-gacha-action',async(event,name,...args)=>{if(!isMain(event)&&!(isIndicator(event)&&['useSubmission','discardSubmission','submissionIp'].includes(name)))throw Error('配信者の管理画面だけで使用できます');if(typeof name!=='string')throw Error('操作が不正です');return (await ready()).topicGachaAction(name,...args.slice(0,2));});
  ipcMain.handle('topic-gacha-dismiss',async event=>{
    if(!isDisplay(event))throw Error('配信の表示部だけで使用できます');
    const server=await ready();
    if(server.getTopicGachaStream().enabled)await server.topicGachaAction('clear');
  });
  ipcMain.handle('topic-gacha-stream',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getTopicGachaStream();});
}
module.exports={registerTopicGacha};

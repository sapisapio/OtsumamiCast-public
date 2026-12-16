// 本体で投票を管理し、配信の表示部からは投票を画面から下ろせる。
function registerListenerPoll({ipcMain,isMain,isDisplay=()=>false,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;server.onListenerPoll(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('listener-poll',event.host);overlayManager.sendToOverlay('listener-poll',event.stream);});}
    return server;
  }
  const mainOnly=(channel,action)=>ipcMain.handle(channel,async(event,...args)=>{if(!isMain(event))throw Error('PC本体の管理画面だけで使用できます');return action(await ready(),...args);});
  mainOnly('trial-features',s=>s.getTrialFeatures());
  mainOnly('trial-feature-set',(s,id,value)=>s.setTrialFeature(id,value));
  mainOnly('listener-poll-state',s=>s.getListenerPoll());
  mainOnly('listener-poll-start',(s,input)=>s.startListenerPoll(input));
  mainOnly('listener-poll-stream-results', (s,value)=>s.setListenerPollStreamResults(value));
  mainOnly('listener-poll-show', (s,value)=>s.setListenerPollStream(value));
  mainOnly('listener-poll-close',s=>s.closeListenerPoll());
  mainOnly('listener-poll-clear',s=>s.clearListenerPoll());
  mainOnly('listener-poll-delete-history',(s,id)=>s.deleteListenerPollHistory(id));
  ipcMain.handle('listener-poll-hide-display',async event=>{
    if(!isDisplay(event))throw Error('配信の表示部だけで使用できます');
    const server=await ready();
    if(server.getListenerPollStream().enabled)await server.setListenerPollStream(false);
  });
  // 配信の画面（オーバーレイ）は、画面に出すと決めたものだけを見る
  ipcMain.handle('listener-poll-stream',async event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return (await ready()).getListenerPollStream();});
}
module.exports={registerListenerPoll};

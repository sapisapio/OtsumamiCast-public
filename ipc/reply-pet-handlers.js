function registerReplyPet({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}){
  let subscribed=false;
  async function ready(){const server=getServer();await server.ready;if(!subscribed){subscribed=true;server.onReplyPet(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('reply-pet',event);overlayManager.sendToOverlay('reply-pet',event);});}return server;}
  for(const [channel,action] of [['reply-pet-state',s=>s.getReplyPet()],['reply-pet-allow',(s,v)=>s.allowReplyPet(v)],['reply-pet-rename',(s,v)=>s.renameReplyPet(v)],['reply-pet-save',s=>s.saveReplyPet()]])ipcMain.handle(channel,async(event,value)=>{if(!(channel==='reply-pet-state'?isAppSender(event):isMain(event)))throw Error('PC本体の管理画面だけで使用できます');return action(await ready(),value);});
}
module.exports={registerReplyPet};

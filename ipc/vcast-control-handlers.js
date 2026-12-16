function registerVcastControl({ipcMain,isMain,isAppSender,mainWindow,overlayManager,getServer=()=>require('../server/index')}) {
  let subscribed=false;
  async function ready(){
  const server=getServer();
  await server.ready;
  if(!subscribed){subscribed=true;server.onVcastControl(state=>{
    const main=mainWindow.getMainWindow();
    if(main && !main.isDestroyed())main.webContents.send('vcast-control-state',state);
    overlayManager.sendToOverlay('vcast-control-state',state);
  });
  if(server.onListenerAvatars)server.onListenerAvatars(state=>{
    const main=mainWindow.getMainWindow();
    if(main && !main.isDestroyed())main.webContents.send('listener-avatars-state',state);
    overlayManager.sendToOverlay('listener-avatars-state',state);
  });}
  return server;
  }
  for(const [channel,action] of [
    ['listener-avatars-state',server=>server.getListenerAvatars()],
    ['listener-avatars-allow',(server,value)=>server.allowListenerAvatars(value)],
    ['listener-avatars-combat',(server,value)=>server.allowListenerAvatarCombat(value)],
    ['listener-avatars-clear',server=>server.clearListenerAvatars()],
    ['vcast-control-state',(server)=>server.getVcastControl()],
    ['vcast-control-allow',(server,value)=>server.allowVcastControl(value)],
    ['vcast-control-revoke',(server)=>server.revokeVcastControl()]
  ])ipcMain.handle(channel,async(event,value)=>{
    if(!(['vcast-control-state','listener-avatars-state'].includes(channel)?isAppSender(event):isMain(event)))throw Error('PC本体の管理画面だけで使用できます');
    const server=await ready();return action(server,value);
  });
}
module.exports={registerVcastControl};

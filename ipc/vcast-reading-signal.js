// 読み上げの持ち主からだけ状態を受け取り、表示用の画面へ中継する。
function registerReadingSignal({ipcMain,isReader,isOwner,isAppSender,send,setTimer=setTimeout,clearTimer=clearTimeout}) {
  let owner=null,timer=null;
  const watched=new WeakSet();
  function clear(){clearTimer(timer);timer=null;if(owner){owner=null;send({active:false});}}
  function state(){return {active:!!owner};}
  ipcMain.on('vcast-reading-active',(event,active)=>{
    if(!isReader(event) || typeof active!=='boolean')return;
    if(!active){if(owner===event.sender)clear();return;}
    if(!isOwner(event))return;
    if(!watched.has(event.sender)){
      watched.add(event.sender);
      for(const name of ['destroyed','render-process-gone'])event.sender.on(name,()=>{if(owner===event.sender)clear();});
      // 埋め込み動画などの画面移動では、読み上げを止めない。
      event.sender.on('did-start-navigation',(navigation,url,inPlace,isMainFrame)=>{if(isMainFrame!==false && !inPlace && owner===event.sender)clear();});
    }
    const changed=owner!==event.sender;owner=event.sender;
    clearTimer(timer);timer=setTimer(clear,3500);timer?.unref?.();
    if(changed)send({active:true});
  });
  ipcMain.handle('vcast-reading-state',event=>{if(!isAppSender(event))throw Error('許可されていない画面です');return state();});
  return {clear,state};
}
module.exports={registerReadingSignal};

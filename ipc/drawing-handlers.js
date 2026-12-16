const fs = require('node:fs/promises');

function registerDrawing({ipcMain,isMain,isAppSender,mainWindow,overlayManager,openPath,recordStamp=()=>{},getServer=()=>require('../server/index')}){
  let subscribed=false, lastAllowed;
  async function ready(){
    const server=getServer();await server.ready;
    if(!subscribed){subscribed=true;
      server.onDrawing(event=>{const main=mainWindow.getMainWindow();if(main&&!main.isDestroyed())main.webContents.send('drawing-event',event);overlayManager.sendToDisplay?.('overlay-shared-drawing',event);
        if(event.allowed!==lastAllowed){lastAllowed=event.allowed;overlayManager.sendToIndicator?.('indicator-shared-drawing',event.allowed);}
      });
      server.onDrawingStamp(stamp=>overlayManager.sendToOverlay('drawing-stamp',stamp));
      if (server.drawingHistory) {
        const notify = value => {
          const main = mainWindow.getMainWindow();
          if (main && !main.isDestroyed()) main.webContents.send('drawing-history-changed', value);
        };
        server.drawingHistory.on('changed', () => notify('changed'));
        server.drawingHistory.on('archive-error', () => notify('error'));
        // 届いたお絵かきスタンプも「届いたスタンプ」の確認画面に並べる。
        server.drawingHistory.on('stamp-saved', id => recordStamp({ drawing:id }));
      }
    }
    return server;
  }
  for(const [channel,action] of [
    ['drawing-state',s=>s.getDrawing()],['drawing-allow',(s,v)=>s.allowDrawing(v)],
    ['drawing-max-watchers',(s,v)=>s.setDrawingMaxWatchers(v)],
    ['drawing-stamps-allow',(s,v)=>s.allowDrawingStamps(v)],['drawing-clear',s=>s.clearDrawing()],
    ['drawing-history-capture',s=>s.drawingHistory.capture()],
    ['drawing-history-list',(s,type)=>s.drawingHistory.list(type)],
    ['drawing-history-preview',(s,type,id)=>s.drawingHistory.preview(type,id)],
    ['drawing-history-save',(s,id)=>s.drawingHistory.save(id)],
    ['drawing-history-folder',async s=>{
      const directory = s.drawingHistory.saveDirectory;
      await fs.mkdir(directory, { recursive:true });
      const error = await openPath(directory);
      if (error) throw Error('保存した絵のフォルダーを開けませんでした');
    }]
  ])ipcMain.handle(channel,async(event,...args)=>{
    if(!(channel==='drawing-state'?isAppSender(event):isMain(event)))throw Error('PC本体の管理画面だけで使用できます');
    return action(await ready(),...args);
  });
  // お絵かきタブを開かなくても、届いたお絵かきスタンプを表示・記録できるよう、アプリの起動時に呼ぶ。
  return { start:()=>ready().catch(error=>console.error('[Drawing] お絵かきの受け取りを準備できません:',error)) };
}
module.exports={registerDrawing};

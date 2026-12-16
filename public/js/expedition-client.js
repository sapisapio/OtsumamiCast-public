// リスナー画面のおつまみ遠征隊（見るだけ。操作の入口は無い）
(function(){
  const panel=document.getElementById('expeditionPanel');if(!panel)return;
  const view=ExpeditionView.create(panel);let socket=null,last=0;
  window.addEventListener('websocket-message',event=>{if(event.detail?.type==='expedition')view.render(event.detail.state);});
  const timer=setInterval(()=>{const ws=window.state?.ws;
    if(ws?.readyState!==1){view.reset();socket=null;return;}
    if(ws!==socket || Date.now()-last>30000){socket=ws;last=Date.now();if(ws.bufferedAmount<65536)ws.send(JSON.stringify({type:'expedition',action:'state'}));}
  },500);
  window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
})();

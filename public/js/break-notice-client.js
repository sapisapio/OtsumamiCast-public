// リスナー画面の休憩・お知らせ（見るだけ）
(function(){
  const panel=document.getElementById('breakNoticePanel');if(!panel)return;
  const view=BreakNoticeView.create(panel);let socket=null,last=0;
  window.addEventListener('websocket-message',event=>{if(event.detail?.type==='break-notice')view.render(event.detail.state);});
  const timer=setInterval(()=>{const ws=window.state?.ws;
    if(ws?.readyState!==1){view.reset();socket=null;return;}
    if(ws!==socket || Date.now()-last>30000){socket=ws;last=Date.now();if(ws.bufferedAmount<65536)ws.send(JSON.stringify({type:'break-notice',action:'state'}));}
  },500);
  window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
})();

(function(){
  const panel=document.getElementById('replyPetPanel');if(!panel)return;
  const view=ReplyPetView.create(panel);let socket=null,last=0;
  window.addEventListener('websocket-message',event=>{if(event.detail?.type==='reply-pet')view.render(event.detail.event);});
  const timer=setInterval(()=>{const ws=window.state?.ws;
    if(ws?.readyState!==1){panel.hidden=true;view.disconnect();socket=null;return;}
    if(ws!==socket || Date.now()-last>3000){socket=ws;last=Date.now();if(ws.bufferedAmount<65536)ws.send(JSON.stringify({type:'reply-pet',action:'state'}));}
  },300);
  window.addEventListener('pagehide',()=>{clearInterval(timer);view.destroy();},{once:true});
})();

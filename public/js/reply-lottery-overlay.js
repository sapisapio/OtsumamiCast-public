(function(){
  const panel=document.getElementById('replyLotteryOverlay'),api=window.electronAPI?.replyLottery;if(!panel||!api)return;
  const view=ReplyLotteryView.create(panel);let revision=0;
  const off=api.onChanged(event=>{revision++;view.render(event);});api.getState().then(state=>{if(!revision)view.render({kind:'state',state});}).catch(()=>{});
  window.addEventListener('pagehide',()=>{off();view.destroy();},{once:true});
})();

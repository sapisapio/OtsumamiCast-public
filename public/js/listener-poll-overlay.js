// 配信の画面のアンケート（配信者が「配信の画面に出す」を選んだときだけ）
(function(){
  const panel=document.getElementById('listenerPollOverlay'),api=window.electronAPI?.listenerPoll;if(!panel||!api)return;
  const view=ListenerPollView.create(panel,{compact:true});let seen=0;
  const off=api.onChanged(state=>{seen++;view.render(state);});
  api.getState().then(state=>{if(!seen)view.render(state);}).catch(()=>{});
  window.addEventListener('pagehide',()=>off(),{once:true});
})();

// 配信の画面のおつまみ遠征隊（お試し機能をオンにしているときだけ出る）
(function(){
  const panel=document.getElementById('expeditionOverlay'),api=window.electronAPI?.expedition;if(!panel||!api)return;
  const view=ExpeditionView.create(panel);let seen=0;
  const off=api.onChanged(state=>{seen++;view.render(state);});
  api.getState().then(state=>{if(!seen)view.render(state);}).catch(()=>{});
  window.addEventListener('pagehide',()=>off(),{once:true});
})();

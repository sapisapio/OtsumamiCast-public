// 配信の画面の休憩・お知らせ（配信者が「配信の画面に出す」を選んでいるときだけ）
(function(){
  const panel=document.getElementById('breakNoticeOverlay'),api=window.electronAPI?.breakNotice;if(!panel||!api)return;
  const view=BreakNoticeView.create(panel);let seen=0;
  const off=api.onChanged(state=>{seen++;view.render(state);});
  api.getState().then(state=>{if(!seen)view.render(state);}).catch(()=>{});
  window.addEventListener('pagehide',()=>off(),{once:true});
})();

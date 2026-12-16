// 配信の画面の話題ガチャ（配信者が「配信の画面に出す」を選んだときだけ）
(function(){
  const panel=document.getElementById('topicGachaOverlay'),api=window.electronAPI?.topicGacha;if(!panel||!api)return;
  const view=TopicGachaView.create(panel);let seen=0;
  let hover=false, dismissing=false;
  const setHover=value=>{
    if(hover===value)return;
    hover=value;
    window.electronAPI.setOverlayHover('topic',value).catch(()=>{});
  };
  panel.title='クリックして話題を下ろす';
  panel.addEventListener('mouseenter',()=>setHover(true));
  panel.addEventListener('mouseleave',()=>setHover(false));
  panel.addEventListener('click',async()=>{
    if(dismissing||!panel.checkVisibility())return;
    dismissing=true;
    try{await api.dismiss();}
    catch(error){console.error('[話題] 表示を下ろせませんでした',error);}
    finally{dismissing=false;}
  });
  new ResizeObserver(()=>{if(!panel.checkVisibility())setHover(false);}).observe(panel);
  const off=api.onChanged(state=>{seen++;view.render(state);});
  api.getState().then(state=>{if(!seen)view.render(state);}).catch(()=>{});
  window.addEventListener('blur',()=>setHover(false));
  window.addEventListener('pagehide',()=>{setHover(false);off();},{once:true});
})();

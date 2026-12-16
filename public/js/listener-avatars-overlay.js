(function(){
  const layer=document.getElementById('listenerAvatarLayer'),api=window.electronAPI?.listenerAvatars;
  if(!layer || !api)return;
  const view=ListenerAvatarView.createView(layer);let revision=0;
  function render(state){view.render(state);ListenerAvatarView.applyHit(document.getElementById('vcastImpact'),state.hostHit);}
  const off=api.onChanged(state=>{revision++;render(state);});
  api.getState().then(state=>{if(!revision)render(state);}).catch(()=>{});
  window.addEventListener('pagehide',()=>{off();view.destroy();},{once:true});
})();

(function(){
const panel=document.getElementById('listenerAvatarsPanel');
if(panel){
  const join=document.getElementById('listenerAvatarJoin'),leave=document.getElementById('listenerAvatarLeave'),status=document.getElementById('listenerAvatarStatus');
  const view=ListenerAvatarView.createView(document.getElementById('listenerAvatarPreview'),{participantOnly:true});
  let current={enabled:false,count:0,limit:24,mineId:null,players:[]};
  const keysHeld=new Set(),pressed=new Set(),input={left:false,right:false,jump:false};
  const socket=()=>window.state?.ws;
  function send(action,extra={}){const ws=socket();if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'listener-avatar',action,...extra}));}
  function recompute(){for(const key of Object.keys(input))input[key]=keysHeld.has(key)||pressed.has(key);if(current.mineId)send('input',input);}
  function stop(){keysHeld.clear();pressed.clear();recompute();}
  function render(state,notice=''){
    const gained=!current.mineId && !!state.mineId;
    if(current.mineId && !state.mineId)stop();
    current=state;panel.hidden=!state.enabled;
    join.disabled=!!state.mineId || state.count>=state.limit;leave.hidden=!state.mineId;
    for(const button of panel.querySelectorAll('[data-avatar-key]'))button.disabled=!state.mineId;
    if(gained)panel.querySelector('[data-avatar-key]')?.focus();
    status.textContent=notice || (state.mineId?`あなたは${state.mineId.slice(1)}番。参加 ${state.count}/${state.limit}人`:`参加 ${state.count}/${state.limit}人。自分の丸アバターで歩けます`);
    document.getElementById('listenerAvatarCombat').hidden=!state.combatEnabled;
    for(const button of panel.querySelectorAll('[data-avatar-attack]'))button.disabled=!state.mineId || !state.combatEnabled;
    view.render(state);
  }
  join.addEventListener('click',()=>send('join'));
  leave.addEventListener('click',()=>{stop();send('leave');});
  for(const button of panel.querySelectorAll('[data-avatar-key]')){
    const key=button.dataset.avatarKey;
    button.addEventListener('pointerdown',event=>{if(!current.mineId)return;event.preventDefault();button.focus();try{button.setPointerCapture(event.pointerId);}catch{}pressed.add(key);recompute();});
    for(const name of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(name,()=>{pressed.delete(key);recompute();});
  }
  for(const button of panel.querySelectorAll('[data-avatar-attack]'))button.addEventListener('click',()=>{if(current.mineId && current.combatEnabled)send('attack',{kind:button.dataset.avatarAttack});});
  const keys={ArrowLeft:'left',a:'left',A:'left',ArrowRight:'right',d:'right',D:'right',ArrowUp:'jump',w:'jump',W:'jump',' ':'jump'};
  window.addEventListener('keydown',event=>{
    if(!current.mineId || !panel.contains(document.activeElement) || event.ctrlKey || event.altKey || event.metaKey)return;
    const attack={j:'punch',J:'punch',k:'kick',K:'kick'}[event.key];
    if(attack){if(current.combatEnabled){event.preventDefault();if(!event.repeat)send('attack',{kind:attack});}return;}
    const key=keys[event.key];if(!key)return;
    event.preventDefault();if(keysHeld.has(key))return;keysHeld.add(key);recompute();
  });
  window.addEventListener('keyup',event=>{const key=keys[event.key];if(key&&keysHeld.delete(key))recompute();});
  window.addEventListener('blur',stop);document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
  window.addEventListener('websocket-message',event=>{
    if(event.detail?.type==='listener-avatars-state')render(event.detail.state,event.detail.notice);
    if(['roomClosed','banned'].includes(event.detail?.type))render({enabled:false,count:0,limit:24,mineId:null,players:[]});
  });
  let lastSocket,lastRequest=0;
  const timer=setInterval(()=>{
    const ws=socket();if(ws?.readyState!==WebSocket.OPEN){render({enabled:false,count:0,limit:24,mineId:null,players:[]});lastSocket=null;return;}
    if(ws!==lastSocket || Date.now()-lastRequest>3000){lastSocket=ws;lastRequest=Date.now();send('state');}
    if(current.mineId && (input.left||input.right||input.jump))send('input',input);
  },100);
  window.addEventListener('pagehide',()=>{stop();if(current.mineId)send('leave');clearInterval(timer);view.destroy();},{once:true});
  render(current);
}

})();

// 操作権はサーバーの接続に結び付く。ボタンを押しただけでは自分の権限を変えない。
const panel=document.getElementById('vcastControlPanel');
if(panel){
  let current={enabled:false,mine:false,occupied:false};
  const held=new Set(),presses=new Set();
  const claim=document.getElementById('vcastControlClaim'),release=document.getElementById('vcastControlRelease'),status=document.getElementById('vcastControlStatus');
  const input={left:false,right:false,jump:false};
  const socket=()=>window.state?.ws;
  function send(action,extra={}){const ws=socket();if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'vcast-control',action,...extra}));}
  function transmit(){if(current.mine)send('input',input);}
  function recompute(){for(const key of Object.keys(input))input[key]=held.has(key)||presses.has(key);transmit();}
  function stop(){held.clear();presses.clear();recompute();}
  function render(state,notice=''){
    const gained=!current.mine && state.mine;
    if(current.mine && !state.mine)stop();
    current=state;panel.hidden=!state.enabled;
    claim.disabled=state.occupied || !state.enabled;release.hidden=!state.mine;
    for(const button of panel.querySelectorAll('[data-vcast-key]'))button.disabled=!state.mine;
    if(gained)panel.querySelector('[data-vcast-key]')?.focus();
    status.textContent=notice || (state.mine?'あなたが操作中。左右／ジャンプ、30秒無操作で解除':state.occupied?'ほかのリスナーが操作中です':'先着1名で配信者のアバターを操作できます');
  }
  claim.addEventListener('click',()=>send('claim'));
  release.addEventListener('click',()=>{stop();send('release');});
  for(const button of panel.querySelectorAll('[data-vcast-key]')){
    const key=button.dataset.vcastKey;
    button.addEventListener('pointerdown',event=>{if(!current.mine)return;event.preventDefault();button.focus();try{button.setPointerCapture(event.pointerId);}catch{}presses.add(key);recompute();});
    for(const name of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(name,()=>{presses.delete(key);recompute();});
  }
  const keys={ArrowLeft:'left',a:'left',A:'left',ArrowRight:'right',d:'right',D:'right',ArrowUp:'jump',w:'jump',W:'jump',' ':'jump'};
  window.addEventListener('keydown',event=>{
    const key=keys[event.key];if(!key || !current.mine || !panel.contains(document.activeElement) || event.ctrlKey || event.altKey || event.metaKey)return;
    event.preventDefault();if(held.has(key))return;held.add(key);recompute();
  });
  window.addEventListener('keyup',event=>{const key=keys[event.key];if(key && held.has(key)){held.delete(key);recompute();}});
  window.addEventListener('blur',stop);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){stop();if(current.mine)send('release');}});
  window.addEventListener('websocket-message',event=>{
    if(event.detail?.type==='vcast-control-state')render(event.detail.state,event.detail.notice);
    if(event.detail?.type==='roomClosed' || event.detail?.type==='banned')render({enabled:false,mine:false,occupied:false});
  });
  let lastSocket,lastRequest=0;
  const timer=setInterval(()=>{
    const ws=socket();
    if(ws?.readyState!==WebSocket.OPEN){render({enabled:false,mine:false,occupied:false});lastSocket=null;return;}
    // 初期データの配信が詰まっていた場合も、最新の操作権へ追い付く。
    if(ws!==lastSocket || Date.now()-lastRequest>3000){lastSocket=ws;lastRequest=Date.now();send('state');}
    if(current.mine && (input.left || input.right || input.jump))transmit();
  },100);
  window.addEventListener('pagehide',()=>{stop();if(current.mine)send('release');clearInterval(timer);},{once:true});
  render(current);
}

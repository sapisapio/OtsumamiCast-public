export async function initReplySlot(){
  const panel=document.getElementById('replySlotHost'),api=window.electronAPI?.replySlot;if(!panel||!api)return;
  await import('../reply-slot-view.js');panel.hidden=false;
  const check=document.getElementById('replySlotAllowed'),status=document.getElementById('replySlotStatus'),view=ReplySlotView.create(document.getElementById('replySlotPreview'));
  let revision=0;
  function render(event){const state=event.state;check.checked=!!state.allowed;status.textContent=!state.allowed?'停止中':!state.enabled?'ホスト開始待ち':'新着レスごとに回転中（過去レスは対象外）';view.render(event);}
  const off=api.onChanged(event=>{revision++;render(event);});
  check.addEventListener('change',async()=>{check.disabled=true;try{render({kind:'state',state:await api.allow(check.checked)});}catch(error){check.checked=!check.checked;status.textContent=error.message;}finally{check.disabled=false;}});
  window.addEventListener('pagehide',()=>{off();view.destroy();},{once:true});
  const seen=revision;const state=await api.getState();if(seen===revision)render({kind:'state',state});
}

export async function initListenerAvatarsHost(){
  const api=window.electronAPI?.listenerAvatars,allowed=document.getElementById('listenerAvatarsAllowed'),status=document.getElementById('listenerAvatarsHostStatus'),clear=document.getElementById('listenerAvatarsClear');
  if(!api || !allowed)return;
  const combat=document.getElementById('listenerAvatarCombatAllowed'),combatStatus=document.getElementById('listenerAvatarCombatStatus');
  let revision=0;
  function render(state){combat.checked=!!state.combatAllowed;combat.disabled=!state.allowed;combatStatus.textContent=!state.combatAllowed?'接触は停止中':state.combatEnabled?'接触を許可中（パンチ・キック）':'接触はホスト開始待ち';allowed.checked=!!state.allowed;clear.disabled=!state.count;status.textContent=!state.allowed?'停止中':!state.enabled?'ホスト開始を待っています':`参加受付中：${state.count}/${state.limit}人`;}
  const off=api.onChanged(state=>{revision++;render(state);});window.addEventListener('pagehide',()=>off(),{once:true});
  allowed.addEventListener('change',async()=>{allowed.disabled=true;try{render(await api.allow(allowed.checked));}catch(error){allowed.checked=!allowed.checked;status.textContent=error.message;}finally{allowed.disabled=false;}});
  combat.addEventListener('change',async()=>{combat.disabled=true;try{render(await api.combat(combat.checked));}catch(error){combat.checked=!combat.checked;combatStatus.textContent=error.message;}finally{combat.disabled=!allowed.checked;}});
  clear.addEventListener('click',async()=>{try{render(await api.clear());}catch(error){status.textContent=error.message;}});
  try{const state=await api.getState();if(!revision)render(state);}catch(error){status.textContent=error.message;}
}

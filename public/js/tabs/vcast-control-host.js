export async function initVcastControlHost(){
  const api=window.electronAPI?.vcastControl;
  const allowed=document.getElementById('vcastControlAllowed'),status=document.getElementById('vcastControlHostStatus'),revoke=document.getElementById('vcastControlRevoke');
  if(!api || !allowed)return;
  let revision=0;
  const render=state=>{
    allowed.checked=!!state.allowed;revoke.disabled=!state.allowed;
    status.textContent=!state.allowed?'停止中':!state.enabled?'ホスト開始・アバター表示を待っています':state.occupied?'リスナーが操作中（30秒操作しないと解除）':'受付中（先着1名）';
  };
  const off=api.onChanged(state=>{revision++;render(state);});
  window.addEventListener('pagehide',()=>off(),{once:true});
  allowed.addEventListener('change',async()=>{allowed.disabled=true;try{render(await api.allow(allowed.checked));}catch(error){allowed.checked=!allowed.checked;status.textContent=error.message;}finally{allowed.disabled=false;}});
  revoke.addEventListener('click',async()=>{try{render(await api.revoke());}catch(error){status.textContent=error.message;}});
  try{const state=await api.getState();if(!revision)render(state);}catch(error){status.textContent=error.message;}
}

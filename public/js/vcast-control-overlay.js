(function(){
  const api=window.electronAPI?.vcastControl,avatar=document.getElementById('vcastAvatar');
  if(!api || !avatar)return;
  let state=null,revision=0;
  function render(){
    if(!state?.enabled){avatar.classList.remove('vcast-controlled');avatar.style.removeProperty('left');avatar.style.removeProperty('right');avatar.style.removeProperty('bottom');avatar.style.removeProperty('translate');return;}
    const width=document.documentElement.clientWidth,height=document.documentElement.clientHeight;
    const x=Math.max(0,Math.min(1,Number(state.x)||0)),y=Math.max(0,Math.min(1,Number(state.y)||0));
    avatar.classList.add('vcast-controlled');
    avatar.style.left=`${Math.max(0,Math.min(12,width-avatar.offsetWidth)) + Math.max(0,width-avatar.offsetWidth-24)*x}px`;
    avatar.style.right='auto';avatar.style.translate='0 0';avatar.style.bottom=`${Math.min(160,height*.35)*y}px`;
  }
  const off=api.onChanged(next=>{revision++;state=next;render();});
  api.getState().then(next=>{if(!revision){state=next;render();}}).catch(()=>{});
  window.addEventListener('resize',render);
  window.addEventListener('vcastConfigRendered',render);
  window.addEventListener('pagehide',()=>off(),{once:true});
})();

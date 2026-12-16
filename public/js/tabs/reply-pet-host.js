export async function initReplyPet(){
  const panel=document.getElementById('replyPetHost'),api=window.electronAPI?.replyPet;if(!panel||!api)return;await import('../reply-pet-view.js');panel.hidden=false;
  const check=document.getElementById('replyPetAllowed'),name=document.getElementById('replyPetName'),status=document.getElementById('replyPetStatus'),saveName=document.getElementById('replyPetRename'),save=document.getElementById('replyPetSave'),view=ReplyPetView.create(document.getElementById('replyPetPreview'));let revision=0;
  function render(event){const s=event.state;check.checked=!!s.allowed;check.disabled=!!s.blocked;saveName.disabled=!!s.blocked;save.disabled=!!s.blocked;if(document.activeElement!==name)name.value=s.name;status.textContent=s.error||(!s.allowed?'停止中（成長は保存して引き継ぎます）':!s.enabled?'ホスト開始待ち':'新着レスで育成中')+(s.limited?'・監視スレ数の上限':'');view.render(event);}
  const off=api.onChanged(event=>{revision++;render(event);});
  for(const [node,action] of [[check,()=>api.allow(check.checked)],[saveName,()=>api.rename(name.value)],[save,()=>api.save()]])node.addEventListener(node===check?'change':'click',async()=>{node.disabled=true;try{render({kind:'state',state:await action()});}catch(error){status.textContent=error.message;const s=await api.getState();check.checked=s.allowed;}finally{node.disabled=false;}});
  window.addEventListener('pagehide',()=>{off();view.destroy();},{once:true});const seen=revision,state=await api.getState();if(seen===revision)render({kind:'state',state});
}

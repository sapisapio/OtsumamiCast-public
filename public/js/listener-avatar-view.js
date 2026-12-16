// 丸アバターの描画は配信画面と参加者の小さな確認画面で共用する。
(function(root){
  function effect(node,key,value,className){
    const sequence=Number.isSafeInteger(value?.sequence)?String(value.sequence):'';
    if(sequence && node.dataset[key]!==sequence){node.dataset[key]=sequence;node.classList.remove(className);void node.offsetWidth;node.classList.add(className);}
    else node.classList.toggle(className,!!sequence);
  }
  function applyHit(node,hit){if(node)effect(node,'hitSequence',hit,'listener-avatar-hit');}
  function createView(container,{participantOnly=false}={}){
    const elements=new Map();let current={enabled:false,players:[],mineId:null};
    const observer=new ResizeObserver(()=>draw());observer.observe(container);
    function draw(){
      const players=(Array.isArray(current.players)?current.players:[]).slice(0,24);
      container.hidden=!current.enabled || !players.length || (participantOnly&&!current.mineId);
      const present=new Set(),width=container.clientWidth,height=container.clientHeight;
      for(const player of players){
        if(typeof player.id!=='string' || !/^p\d{1,15}$/.test(player.id))continue;
        present.add(player.id);let node=elements.get(player.id);
        if(!node){node=document.createElement('div');node.className='listener-avatar';node.dataset.playerId=player.id;const label=document.createElement('span');label.textContent=player.id.slice(1);label.className='listener-avatar-number';node.append(label);const strike=document.createElement('span');strike.className='listener-avatar-strike';strike.hidden=true;node.append(strike);const hit=document.createElement('span');hit.className='listener-avatar-hit-mark';hit.textContent='✦';hit.hidden=true;node.append(hit);container.append(node);elements.set(player.id,node);}
        node.classList.toggle('is-mine',player.id===current.mineId);
        const direction=Number(player.direction)<0?-1:1;
        node.classList.toggle('is-facing-left',direction<0);
        const attack=['punch','kick'].includes(player.attack?.kind)?player.attack:null;
        const attackDirection=attack?.direction===-1?-1:1;node.classList.toggle('is-attack-left',attackDirection<0);node.style.setProperty('--attack-direction',String(attackDirection));
        const strike=node.querySelector('.listener-avatar-strike');strike.hidden=!attack;strike.textContent=attack?.kind==='kick'?'🦶':'👊';
        node.classList.toggle('is-kicking',attack?.kind==='kick');effect(node,'attackSequence',attack,'is-attacking');
        applyHit(node,player.hit);node.querySelector('.listener-avatar-hit-mark').hidden=!player.hit;

        node.style.setProperty('--avatar-color',/^#[a-f0-9]{6}$/i.test(player.color)?player.color:'#3b82f6');
        const x=Math.max(0,Math.min(1,Number(player.x)||0)),y=Math.max(0,Math.min(1,Number(player.y)||0));
        node.style.left=`${Math.max(0,Math.min(12,width-36))+Math.max(0,width-60)*x}px`;
        node.style.bottom=`${Math.min(160,height*.55)*y}px`;
        node.setAttribute('aria-label',`${player.id.slice(1)}番のアバター${player.id===current.mineId?'（あなた）':''}`);
      }
      for(const [id,node] of elements)if(!present.has(id)){node.remove();elements.delete(id);}
    }
    return {render(state){current=state;draw();},destroy(){observer.disconnect();elements.forEach(node=>node.remove());elements.clear();}};
  }
  root.ListenerAvatarView={createView,applyHit};
})(globalThis);

(function(root){
  const icons=['🥚','🐣','🐥','🐧','🐲'];
  function create(container){
    container.innerHTML='<div class="pet-name"></div><div class="pet-main"><div class="pet-icon" aria-hidden="true"></div><div><div class="pet-stage"></div><div class="pet-xp"></div><progress class="pet-progress" max="100" value="0" aria-label="進化までの成長"></progress><div class="pet-action" role="status"></div></div></div><div class="pet-needs"></div><div class="pet-help">!ごはん・!あそぶ・!なでる</div>';
    let revision=-1;const find=selector=>container.querySelector(selector);
    function render(event){const s=event?.state;if(!s||s.revision<revision)return;container.hidden=!s.enabled;if(s.revision===revision)return;revision=s.revision;
      find('.pet-name').textContent=String(s.name||'おつまみっこ');find('.pet-icon').textContent=icons[s.stage]||icons[0];find('.pet-stage').textContent=String(s.stageName||'たまご');
      find('.pet-xp').textContent=`${s.xp||0} XP`+(s.nextXp===null?' / 進化完了':` / 次は${s.nextXp} XP`);
      find('.pet-progress').value=s.nextXp===null?100:Math.max(0,Math.min(100,((s.xp-s.baseXp)/(s.nextXp-s.baseXp))*100));
      find('.pet-action').textContent=s.lastAction||'新着レスを待っています';find('.pet-needs').textContent=`満腹 ${s.hunger} / ごきげん ${s.mood} / 元気 ${s.energy}`;
      if(event.kind==='change'&&s.enabled){container.classList.remove('pet-react');void container.offsetWidth;container.classList.add('pet-react');}
      if(!s.enabled)container.classList.remove('pet-react');
    }
    return {render,disconnect(){revision=-1;container.classList.remove('pet-react');},destroy(){container.classList.remove('pet-react');}};
  }
  root.ReplyPetView={create};
})(globalThis);

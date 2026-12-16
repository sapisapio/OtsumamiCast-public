// おつまみ遠征隊の表示部品（配信の画面・リスナー画面・本体の見本で共通）。文字は textContent で入れる
(function(root){
  const el=(tag,cls,parent)=>{const e=document.createElement(tag);if(cls)e.className=cls;parent?.append(e);return e;};
  const num=(v,max=1e9)=>Number.isFinite(v)?Math.max(0,Math.min(max,v)):0;
  const COLOR=/^#[0-9a-f]{6}$/i;
  function create(container){
    container.replaceChildren();
    const head=el('div','exp-head',container),area=el('span','exp-area',head),level=el('span','exp-level',head);
    const road=el('div','exp-road',container),party=el('div','exp-party',road);
    const hero=el('img','exp-hero',party);hero.alt='';const mates=[el('span','exp-mate',party),el('span','exp-mate',party)];
    const goal=el('span','exp-goal',road);
    const bars=el('div','exp-bars',container);
    el('span','',bars).textContent='経験値';const xp=el('progress','',bars);
    el('span','',bars).textContent='援護のため';const charge=el('progress','',bars);charge.max=100;
    const event=el('div','exp-event',container),log=el('div','exp-log',container),equip=el('div','exp-equip',container),rest=el('div','exp-rest',container);
    let revision=-1,lastEvent=0,image='';
    function render(state){
      if(!state||typeof state!=='object')return;
      if(Number.isInteger(state.revision)&&state.revision<revision)return;revision=state.revision??revision;
      container.hidden=!state.enabled;if(container.hidden)return;
      area.textContent=typeof state.area==='string'?state.area:'';
      level.textContent=`Lv ${num(state.level,999)}`;
      // Vcast の画像が無ければ仮の丸（背景色だけ）
      const src=typeof state.hero==='string'&&/^\/images\/[A-Za-z0-9._-]+(\?v=\d+)?$/.test(state.hero)?state.hero:'';
      if(src!==image){image=src;if(src)hero.src=src;else hero.removeAttribute('src');}
      // 仲間は色の丸と名前の頭文字
      const members=Array.isArray(state.party)?state.party:[];
      mates.forEach((m,i)=>{const p=members[i];const ok=p&&typeof p.name==='string'&&COLOR.test(p.color);m.hidden=!ok;if(ok){m.style.background=p.color;m.textContent=[...p.name][0]||'';m.title=p.name;}});
      const steps=num(state.steps,100)||10,step=num(state.step,steps);
      party.style.left=`calc(${Math.round(step/steps*100)}% - ${Math.round(step/steps*60)}px)`;
      goal.textContent=state.boss?'👑':'🚩';
      container.classList.toggle('exp-walk',!!state.running);
      xp.max=num(state.need)||1;xp.value=state.need?num(state.xp):xp.max;
      charge.value=num(state.charge,100);
      const ev=state.event&&typeof state.event.text==='string'?state.event:{text:'',kind:'',at:0};
      event.textContent=ev.text.slice(0,120);
      container.classList.toggle('exp-combo',ev.kind==='combo'||ev.kind==='level');
      if(ev.at!==lastEvent){lastEvent=ev.at;container.classList.remove('exp-pop');void container.offsetWidth;container.classList.add('exp-pop');}
      // 最近の出来事（配信者が出すと決めたときだけ届く。今の出来事と同じものは重ねない）
      const lines=Array.isArray(state.log)?state.log.filter(e=>e&&typeof e.text==='string'&&e.at!==ev.at).slice(-2):[];
      log.replaceChildren(...lines.map(e=>{const d=el('div');d.textContent=e.text.slice(0,120);return d;}));
      const gear=Array.isArray(state.equip)?state.equip.filter(e=>e&&typeof e.name==='string'&&e.name).map(e=>e.name.slice(0,24)):[];
      equip.textContent=gear.length?`装備：${gear.join('・')}`:'';
      rest.textContent=state.running?'':'ホストを開始すると出発します';
    }
    return {render,reset(){revision=-1;container.hidden=true;}};
  }
  root.ExpeditionView={create};
})(globalThis);

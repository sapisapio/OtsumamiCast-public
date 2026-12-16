// あそびタブのおつまみ遠征隊（お試し機能）。勝手に進む。仲間の入れ替え（配信の前後）・図鑑・最近の出来事
export async function initExpedition(){
  const panel=document.getElementById('expeditionHost'),api=window.electronAPI?.expedition;if(!panel||!api)return;
  await import('../expedition-view.js');panel.hidden=false;
  const $=id=>document.getElementById(id);
  const off=$('expeditionOff'),body=$('expeditionBody'),status=$('expeditionStatus'),bag=$('expeditionBag');
  const enabled=$('expeditionTrialEnabled'), trial=window.electronAPI?.trialFeatures;
  const party=$('expeditionParty'),members=$('expeditionMembers'),showLog=$('expeditionShowLog'),log=$('expeditionLog'),dex=$('expeditionDex'),message=$('expeditionMessage');
  const view=ExpeditionView.create($('expeditionPreview'));let revision=-1,busy=false,current=null;
  const text=(tag,value,cls)=>{const e=document.createElement(tag);e.textContent=value;if(cls)e.className=cls;return e;};
  const time=at=>new Date(at).toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'});
  async function run(action){
    if(busy)return;busy=true;message.textContent='';
    try{render(await action());}
    catch(error){message.textContent=String(error.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');}
    finally{busy=false;}
  }
  function render(s){
    if(!s||s.revision<revision)return;revision=s.revision;current=s;
    enabled.checked=s.enabled;
    off.hidden=s.enabled;body.hidden=!s.enabled;if(!s.enabled)return;
    view.render(s);
    status.textContent=s.error||`攻撃 ${s.power}・素材の拾いやすさ ${s.find}%・敵に会う間隔 ${Math.round(s.interval)}秒・最も進んだ所：${s.best}`
      +`\n倒した敵 ${s.wins}・拾った装備 ${s.found}・レスの行動 ${s.actions}・応援 ${s.cheer}`+(s.limited?'\n見ているスレッドが多すぎるため、新しいスレッドのレスは数えていません':'');
    bag.replaceChildren();
    for(const e of s.equip)bag.append(text('div',`${e.slot}：${e.name?`${e.name}（${e.power}）`:'なし'}`));
    bag.append(text('div','素材：'+(s.materials.length?s.materials.map(m=>`${m.name}×${m.count}`).join('・'):'なし')));
    // 仲間（歩いている間は入れ替えない）
    party.replaceChildren();
    s.partyIds.forEach((id,slot)=>{
      const select=document.createElement('select');select.disabled=s.running;select.setAttribute('aria-label',`仲間${slot+1}`);
      select.append(new Option('（いない）',''));
      for(const m of s.members)if(m.unlocked){const o=new Option(`${m.name}（${m.desc}）`,m.id);o.selected=m.id===id;select.append(o);}
      select.addEventListener('change',()=>run(()=>api.action('member',slot,select.value||null)));
      party.append(select);
    });
    party.title=s.running?'ホストを解除すると入れ替えられます':'';
    members.textContent='まだ仲間にできない人：'+(s.members.filter(m=>!m.unlocked).map(m=>`${m.name}（${m.unlockArea}に着くと）`).join('・')||'なし');
    showLog.checked=s.showLog;
    log.replaceChildren(...s.fullLog.slice().reverse().map(e=>text('div',`${time(e.at)} ${e.text}`,'exp-host-log-item')));
    if(!s.fullLog.length)log.append(text('div','まだありません'));
    // 図鑑（まだ見ていないものは「？」）
    const table=document.createElement('table');table.className='exp-dex';
    const head=table.insertRow();for(const h of ['地域','素材','敵','','ぬし','ぶき','よろい','おまもり'])head.append(text('th',h));
    for(const row of s.dex){const tr=table.insertRow();for(const v of [row.area,row.material,...row.enemies,...row.gear])tr.append(text('td',v||'？'));}
    dex.replaceChildren(table);
  }
  enabled.addEventListener('change',async()=>{
    if(!trial)return;
    enabled.disabled=true;
    try{
      await run(async()=>{
        await trial.set('expedition',enabled.checked);
        return api.getState();
      });
    }finally{
      if(current)enabled.checked=current.enabled;
      enabled.disabled=false;
    }
  });
  showLog.addEventListener('change',()=>run(()=>api.action('showLog',showLog.checked)));
  const stop=api.onChanged(render);
  window.addEventListener('pagehide',()=>stop(),{once:true});
  render(await api.getState());
  enabled.disabled=!trial;
}

// 投票の作成、締め切り、過去の結果の管理。
const START_OPTIONS=2,MAX_OPTIONS=8;
const pad=n=>String(n).padStart(2,'0');
const when=t=>{const d=new Date(t);return `${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;};

export async function initListenerPoll(){
  const panel=document.getElementById('listenerPollHost'),api=window.electronAPI?.listenerPoll;if(!panel||!api)return;
  await import('../listener-poll-view.js');panel.hidden=false;
  const $=id=>document.getElementById(id);
  const off=$('listenerPollOff'),body=$('listenerPollBody'),status=$('listenerPollStatus'),current=$('listenerPollCurrent'),form=$('listenerPollForm');
  const question=$('listenerPollQuestion'),options=$('listenerPollOptions'),addOption=$('listenerPollAddOption'),closeMode=$('listenerPollCloseMode'),closeAt=$('listenerPollCloseAt');
  const onStream=$('listenerPollOnStream'),results=$('listenerPollResults'),start=$('listenerPollStart'),closeBtn=$('listenerPollClose'),clearBtn=$('listenerPollClear'),history=$('listenerPollHistory');
  const view=ListenerPollView.create($('listenerPollPreview'),{compact:true});
  const currentShow=$('listenerPollShowCurrent');
  const currentCounts=$('listenerPollCountCurrent'),countRow=$('listenerPollCountCurrentRow'),streamCounts=$('listenerPollStreamCounts');
  let revision=-1;
  let renderedState;
  const draft=()=>({question:question.value,options:[...options.querySelectorAll('input')].map(input=>input.value)});

  function addOptionInput(){
    if(options.children.length>=MAX_OPTIONS)return;
    const input=document.createElement('input');input.type='text';input.maxLength=40;input.placeholder=`選択肢${options.children.length+1}`;
    input.setAttribute('aria-label',input.placeholder);
    options.append(input);addOption.disabled=options.children.length>=MAX_OPTIONS;
  }
  for(let i=0;i<START_OPTIONS;i++)addOptionInput();
  addOption.addEventListener('click',addOptionInput);
  const draftOptionsKey='listenerPollDraftOptions';
  try {
    const saved=JSON.parse(window.appPrefs.getItem(draftOptionsKey));
    if(Array.isArray(saved)){
      const [deadline,visibility,onDisplay,countsOnDisplay]=saved;
      if(deadline==='time')closeMode.value='time';
      if(visibility==='always')results.value='always';
      onStream.checked=onDisplay===true;
      if(streamCounts)streamCounts.checked=countsOnDisplay===true;
    }
  } catch(error) {
    console.warn('[投票] 作成オプションを読み取れませんでした',error);
  }
  const syncDeadline=()=>{closeAt.hidden=closeMode.value!=='time';};
  syncDeadline();
  for(const control of [closeMode,results,onStream,streamCounts].filter(Boolean)){
    control.addEventListener('change',()=>{
      syncDeadline();
      window.appPrefs.setItem(draftOptionsKey,JSON.stringify([closeMode.value,results.value,onStream.checked,streamCounts?.checked===true]));
    });
  }

  function render(s){
    if(!s||s.revision<revision)return;revision=s.revision;
    off.hidden=s.enabled;body.hidden=!s.enabled;if(!s.enabled)return;
    renderedState=s;
    const p=s.current,open=!!p&&p.closedAt===null;
    if(currentShow)currentShow.checked=p?.showOnStream===true;
    if(currentCounts)currentCounts.checked=p?.showStreamResults??(p?.showResults==='always');
    if(countRow)countRow.hidden=!open;
    current.hidden=!p;form.hidden=open;closeBtn.hidden=!open;clearBtn.hidden=!p||open;
    if(p)view.render({enabled:true,revision:s.revision,poll:{id:p.id,question:p.question,options:p.options,closesAt:p.closesAt,closed:!open,counts:p.counts,total:p.total,myVote:null}});
    status.textContent=s.error||'';
    history.replaceChildren();
    if(!s.history.length){const empty=document.createElement('div');empty.className='small-text';empty.textContent='まだありません';history.append(empty);}
    for(const h of s.history){
      const item=document.createElement('div');item.className='poll-history-item';
      const head=document.createElement('div');head.textContent=`${when(h.closedAt)}　${h.question}`;
      const total=h.counts.reduce((a,b)=>a+b,0);
      const line=document.createElement('div');line.textContent=h.options.map((o,i)=>`${o}：${h.counts[i]}票`).join('　')+`　（合計 ${total}票）`;
      const del=document.createElement('button');del.type='button';del.className='btn btn-small';del.textContent='削除';
      del.addEventListener('click',()=>run(()=>api.deleteHistory(h.id)));
      line.append(del);item.append(head,line);history.append(item);
    }
  }
  async function run(action){
    for(const b of [start,closeBtn,clearBtn])b.disabled=true;
    try{const s=await action();render(s);return true;}
    catch(error){status.textContent=String(error.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');return false;}
    finally{for(const b of [start,closeBtn,clearBtn])b.disabled=false;}
  }
  currentShow?.addEventListener('change',async()=>{
    await run(()=>api.show(currentShow.checked));
    currentShow.checked=renderedState?.current?.showOnStream===true;
  });
  currentCounts?.addEventListener('change',async()=>{
    await run(()=>api.showStreamResults(currentCounts.checked));
    const p=renderedState?.current;currentCounts.checked=p?.showStreamResults??(p?.showResults==='always');
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    let closesAt=null;
    if(closeMode.value==='time'){const t=new Date(closeAt.value).getTime();if(!closeAt.value||!Number.isFinite(t)){status.textContent='締め切りの日時を選んでください';return;}closesAt=t;}
    const ok=await run(()=>api.start({...draft(),closesAt,showOnStream:onStream.checked,showResults:results.value,showStreamResults:streamCounts?.checked}));
    if(ok){question.value='';options.replaceChildren();for(let index=0;index<START_OPTIONS;index++)addOptionInput();}
  });
  closeBtn.addEventListener('click',()=>run(()=>api.close()));
  clearBtn.addEventListener('click',()=>run(()=>api.clear()));

  const stop=api.onChanged(render);
  window.addEventListener('pagehide',()=>stop(),{once:true});
  render(await api.getState());
}

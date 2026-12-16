import { initDrawingHistory } from './drawing-history.js';

export async function initDrawingHost(){
  const panel=document.getElementById('drawingHost'),api=window.electronAPI?.drawing;if(!panel||!api)return;
  panel.hidden=false;
  const canvas=document.getElementById('drawingHostCanvas'),board=DrawingBoard.createShared(canvas),allowed=document.getElementById('drawingAllowed'),stamps=document.getElementById('drawingStampsAllowed'),clear=document.getElementById('drawingClear'),status=document.getElementById('drawingHostStatus');
  const maxWatchers=document.getElementById('drawingMaxWatchers');
  const setHistoryCapture = initDrawingHistory(api);
  let current={epoch:0,version:0},revision=0;
  function render(state){current=state;if(document.activeElement!==maxWatchers)maxWatchers.value=state.wanted.maxWatchers;allowed.checked=!!(state.wanted?.allowed??state.allowed);stamps.checked=!!(state.wanted?.stamps??state.stampsAllowed);clear.disabled=!state.version;setHistoryCapture(Boolean(state.version));status.textContent=!state.allowed?(state.wanted?.allowed?'配信を始めると全体お絵かきを受け付けます。':'全体お絵かきは停止中。個人のスタンプ作成とは別に許可できます。'):!state.enabled?'ホスト開始待ち':`全体お絵かき受付中。共有キャンバスは配信終了でリセットされます。`;}
  function snapshot(state){board.reset(state.patch, state.upper);render(state);}
  async function load(){const seen=revision;const state=await api.getState();if(revision===seen)snapshot(state);}
  const off=api.onChanged(event=>{
    revision++;
    if(['stroke','undo','redo'].includes(event.kind)&&event.epoch===current.epoch&&event.version===current.version+1){board.receive(event);render(event);}
    else if(event.kind==='reset'){board.reset();render(event);}
    else if(event.epoch!==current.epoch||event.version!==current.version)load().catch(error=>status.textContent=error.message);
    else render(event);
  });
  try{await load();}catch(error){off();throw error;}
  for(const [node,action]of [[allowed,()=>api.allow(allowed.checked)],[stamps,()=>api.allowStamps(stamps.checked)],[clear,()=>api.clear()]])node.addEventListener(node===clear?'click':'change',async()=>{node.disabled=true;try{snapshot(await action());}catch(error){render(current);status.textContent=error.message;}finally{node.disabled=node===clear&&!current.version;}});
  maxWatchers.disabled=false;
  maxWatchers.addEventListener('change',async()=>{
    if(!maxWatchers.reportValidity()){maxWatchers.value=current.wanted.maxWatchers;return;}
    maxWatchers.disabled=true;
    try{
      const state=await api.setMaxWatchers(maxWatchers.valueAsNumber);
      maxWatchers.value=state.wanted.maxWatchers;
    }catch(error){
      maxWatchers.value=current.wanted.maxWatchers;
      status.textContent=error.message;
    }finally{maxWatchers.disabled=false;}
  });
  window.addEventListener('pagehide',off,{once:true});
}

(function(root){
  const symbols=['🍒','🍋','🔔','⭐','７'];
  function create(container){
    container.innerHTML='<div class="slot-title">レス連動ミニスロット</div><div class="slot-reels" aria-hidden="true"><span class="slot-reel">―</span><span class="slot-reel">―</span><span class="slot-reel">―</span></div><div class="slot-result" role="status">新着レスを待っています</div><div class="slot-total"></div><div class="slot-recent" aria-label="直近の結果"></div>';
    const reels=[...container.querySelectorAll('.slot-reel')],label=container.querySelector('.slot-result');
    let revision=-1,lastId=0,queue=[],timer=null,active=false,disposed=false;
    function valid(item){return item&&Number.isSafeInteger(item.id)&&item.id>0&&Number.isSafeInteger(item.number)&&item.number>0&&Array.isArray(item.symbols)&&item.symbols.length===3&&item.symbols.every(n=>Number.isInteger(n)&&n>=0&&n<5)&&['none','pair','triple'].includes(item.match);}
    function show(item){reels.forEach((node,i)=>node.textContent=symbols[item.symbols[i]]);label.textContent=`レス${item.number}：${item.match==='triple'?'3つそろった！':item.match==='pair'?'ペア！':'次に期待'}`;container.classList.toggle('slot-win',item.match==='triple');}
    function clear(){clearTimeout(timer);timer=null;queue=[];active=false;container.classList.remove('is-spinning','slot-win');reels.forEach(n=>n.textContent='―');label.textContent='新着レスを待っています';}
    function next(){
      if(disposed||active||!queue.length)return;const item=queue.shift();active=true;
      container.classList.remove('is-spinning','slot-win');void container.offsetWidth;container.classList.add('is-spinning');reels.forEach((node,i)=>node.textContent=symbols[item.symbols[i]]);label.textContent=`レス${item.number}：回転中…`;
      let phase=0;
      function turn(){
        phase++;
        reels.forEach((node,i)=>node.textContent=symbols[phase*75<450+i*150?(phase+i*2)%symbols.length:item.symbols[i]]);
        if(phase<10){timer=setTimeout(turn,75);return;}
        show(item);container.classList.remove('is-spinning');timer=setTimeout(()=>{active=false;next();},250);
      }
      timer=setTimeout(turn,75);
    }
    function render(event){
      const state=event?.state;if(!state||state.revision<revision)return;container.hidden=!state.enabled;if(state.revision===revision)return;revision=state.revision;
      if(!state.enabled){clear();return;}
      container.querySelector('.slot-total').textContent=`${state.total||0}回転 / 3つぞろい ${state.triples||0}回 / ペア ${state.pairs||0}回`+(state.limited?'（監視スレ数の上限）':'');
      const recent=(state.recent||[]).filter(valid).slice(-8),history=container.querySelector('.slot-recent');history.replaceChildren();
      for(const item of recent){const entry=document.createElement('span');entry.className='slot-history'+(item.match==='triple'?' slot-history-win':'');entry.textContent=item.symbols.map(n=>symbols[n]).join('');entry.title=`レス${item.number}`;history.append(entry);}
      if(event.kind==='batch'){for(const item of (event.results||[]).filter(valid)){if(item.id<=lastId)continue;lastId=item.id;queue.push(item);}queue=queue.slice(-8);next();}
      else if(!active&&!queue.length&&recent.length){show(recent.at(-1));lastId=Math.max(lastId,recent.at(-1).id);}
      else if(!recent.length)clear();
    }
    clear();return {render,disconnect(){clear();revision=-1;lastId=0;},destroy(){disposed=true;clear();}};
  }
  root.ReplySlotView={create};
})(globalThis);

(function(root){
  // 本体・配信の画面・リスナー画面で同じ色を使う（サーバーの COLORS と同じ並び）
  const palette={white:['白','#f8fafc'],blue:['青','#3b82f6'],yellow:['黄','#facc15'],green:['緑','#22c55e'],red:['赤','#ef4444'],rainbow:['虹','conic-gradient(#ef4444,#f97316,#facc15,#22c55e,#3b82f6,#8b5cf6,#ef4444)']};
  function create(container){
    container.innerHTML='<div class="lottery-machine" aria-hidden="true"><div class="lottery-drum"></div><div class="lottery-handle"></div><div class="lottery-ball"></div></div><div class="lottery-text"><strong>レス抽選</strong><div class="lottery-result" role="status">新着レスを待っています</div><div class="lottery-total"></div><div class="lottery-recent" aria-label="直近の結果"></div></div>';
    let revision=-1,queue=[],timer=null,active=false,latest=null,lastId=0,disposed=false;
    const ball=container.querySelector('.lottery-ball'),result=container.querySelector('.lottery-result');
    function valid(item){return item&&Number.isSafeInteger(item.id)&&item.id>0&&Number.isSafeInteger(item.number)&&item.number>0&&Object.hasOwn(palette,item.color);}
    function show(item){if(!valid(item))return;latest=item;ball.style.background=palette[item.color][1];ball.hidden=false;result.textContent=`レス${item.number} → ${palette[item.color][0]}`;}
    function next(){
      if(disposed || active || !queue.length)return;active=true;const item=queue.shift();
      container.classList.remove('is-rolling');void container.offsetWidth;container.classList.add('is-rolling');show(item);
      timer=setTimeout(()=>{active=false;container.classList.remove('is-rolling');next();},650);
    }
    function clear(){clearTimeout(timer);timer=null;queue=[];active=false;latest=null;ball.hidden=true;container.classList.remove('is-rolling');result.textContent='新着レスを待っています';}
    function render(event){
      const state=event?.state;if(!state||state.revision<revision)return;
      container.hidden=!state.enabled;if(state.revision===revision)return;revision=state.revision;
      if(!state.enabled){clear();return;}
      const recent=(state.recent||[]).filter(valid).slice(-12);
      container.querySelector('.lottery-total').textContent=`合計 ${state.total||0}回`+(state.limited?'（監視スレ数の上限）':'');
      const history=container.querySelector('.lottery-recent');history.replaceChildren();
      for(const item of recent){const dot=document.createElement('span');dot.className='lottery-dot';dot.style.background=palette[item.color][1];dot.title=`レス${item.number}：${palette[item.color][0]}`;history.append(dot);}
      if(event.kind==='batch'){
        for(const item of (event.results||[]).filter(valid)){if(item.id<=lastId)continue;lastId=item.id;queue.push(item);}
        queue=queue.slice(-12);next();
      }else if(!active && !queue.length && recent.length){show(recent.at(-1));lastId=Math.max(lastId,recent.at(-1).id);}
      else if(!recent.length)clear();
    }
    clear();return {render,disconnect(){clear();revision=-1;lastId=0;},destroy(){disposed=true;clear();}};
  }
  root.ReplyLotteryView={create,palette};
})(globalThis);

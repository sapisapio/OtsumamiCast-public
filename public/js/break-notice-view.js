// 休憩・お知らせの表示部品（配信の画面・リスナー画面・本体の見本で共通）。文字は textContent で入れる
// 残り時間は受け取ったときからこの画面の時計で数え下ろす（配信者の PC と時刻が合っていなくてもずれない）
(function(root){
  function format(ms){
    const total=Math.ceil(ms/1000),h=Math.floor(total/3600),m=Math.floor(total%3600/60),s=total%60,two=n=>String(n).padStart(2,'0');
    return h?`${h}:${two(m)}:${two(s)}`:`${m}:${two(s)}`;
  }
  function create(container){
    container.replaceChildren();
    const text=document.createElement('div');text.className='notice-text';
    const count=document.createElement('div');count.className='notice-count';
    container.append(text,count);
    let revision=-1,endAt=null,timer=null;
    function tick(){
      const left=endAt===null?0:endAt-performance.now();
      count.hidden=endAt===null||left<=0;
      if(!count.hidden)count.textContent='あと '+format(left);
      else{clearInterval(timer);timer=null;}
    }
    function render(state){
      if(!state||typeof state!=='object')return;
      if(Number.isInteger(state.revision)&&state.revision<revision)return;revision=state.revision??revision;
      const n=state.notice;container.hidden=!state.enabled||!n||typeof n.text!=='string';
      clearInterval(timer);timer=null;
      if(container.hidden){endAt=null;return;}
      text.textContent=n.text;
      endAt=Number.isFinite(n.remaining)&&n.remaining>0?performance.now()+Math.min(n.remaining,180*60000):null;
      tick();if(endAt!==null)timer=setInterval(tick,250);
    }
    return {render,reset(){revision=-1;endAt=null;clearInterval(timer);timer=null;container.hidden=true;}};
  }
  root.BreakNoticeView={create,format};
})(globalThis);

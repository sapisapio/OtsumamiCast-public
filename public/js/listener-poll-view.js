// アンケートの表示部品（配信の画面・リスナー画面・本体の見本で共通）
// 文字はすべて textContent で入れる。onVote を渡すと選択肢を押して投票できる
(function(root){
  const pad=n=>String(n).padStart(2,'0');
  function when(time){const d=new Date(time);return `${d.getMonth()+1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;}
  function valid(p){return p&&typeof p.id==='string'&&typeof p.question==='string'&&Array.isArray(p.options)&&p.options.length>=2&&p.options.length<=8&&p.options.every(o=>typeof o==='string');}
  function create(container,{onVote=null,compact=false}={}){
    if(compact){container.classList.replace('listener-poll','display-card');container.classList.add('poll-compact');}
    container.replaceChildren();
    const title=document.createElement('div');title.className=compact?'display-card-title':'poll-title';title.textContent='投票';
    const question=document.createElement('div');question.className=compact?'display-card-text':'poll-question';
    const list=document.createElement('div');list.className='poll-options';
    const foot=document.createElement('div');foot.className=compact?'display-card-detail':'poll-foot';
    container.append(title,question,list,foot);
    let revision=-1;
    function render(state){
      if(!state||typeof state!=='object')return;
      if(Number.isInteger(state.revision)&&state.revision<revision)return;revision=state.revision??revision;
      const p=state.poll;container.hidden=!state.enabled||!valid(p);if(container.hidden)return;
      question.textContent=p.question;list.replaceChildren();
      const counts=Array.isArray(p.counts)&&p.counts.length===p.options.length?p.counts:null,total=counts?counts.reduce((a,b)=>a+(Number(b)||0),0):0;
      const canVote=!!onVote&&!p.closed&&p.myVote==null;
      p.options.forEach((text,i)=>{
        const row=document.createElement(canVote?'button':'div');row.className='poll-option';if(canVote){row.type='button';row.addEventListener('click',()=>onVote(p.id,i));}
        if(p.myVote===i)row.classList.add('is-mine');
        const bar=document.createElement('span');bar.className='poll-bar';bar.style.width=counts&&total?`${Math.round(counts[i]/total*100)}%`:'0%';
        const label=document.createElement('span');label.className='poll-label';label.textContent=(p.myVote===i?'✓ ':'')+text;
        const num=document.createElement('span');num.className='poll-count';num.textContent=counts?`${counts[i]}票`:'';
        row.append(bar,label,num);list.append(row);
      });
      const parts=[];
      if(p.closed)parts.push('締め切りました');
      else if(Number.isSafeInteger(p.closesAt))parts.push(`${when(p.closesAt)} まで`);
      if(counts)parts.push(`合計 ${total}票`);else if(!compact)parts.push('結果は締め切り後');
      if(canVote)parts.push('押して投票');
      else if(onVote&&p.myVote!=null)parts.push('投票済み');
      foot.textContent=parts.join('・');
    }
    return {render,reset(){revision=-1;container.hidden=true;}};
  }
  root.ListenerPollView={create};
})(globalThis);

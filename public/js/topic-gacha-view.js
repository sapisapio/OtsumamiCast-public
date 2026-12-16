// トークデッキの表示部品。配信者画面・リスナー画面・配信の画面で使う。
(function(root){
  function create(container,{placeholder=''}={}){
    container.replaceChildren();
    container.classList.add('display-card');
    const title=document.createElement('div');title.className='display-card-title';title.textContent='話題';
    const text=document.createElement('div');text.className='display-card-text';
    container.append(title,text);
    let revision=-1;
    function render(state){
      if(!state||typeof state!=='object')return;
      if(Number.isInteger(state.revision)&&state.revision<revision)return;revision=state.revision??revision;
      const active=state.enabled&&typeof state.topic?.text==='string';
      container.hidden=!active&&!placeholder;
      if(container.hidden)return;
      const content=active?state.topic.text:placeholder;
      const changed=active&&text.textContent!==content;
      text.textContent=content;
      text.classList.toggle('topic-placeholder',!active);
      if(changed){container.classList.remove('topic-pop');void container.offsetWidth;container.classList.add('topic-pop');}
    }
    return {render,reset(){revision=-1;container.hidden=true;}};
  }
  root.TopicGachaView={create};
})(globalThis);

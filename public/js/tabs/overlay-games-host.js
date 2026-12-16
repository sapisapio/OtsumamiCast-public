// 配信の画面の置き方。レス遊びごとに出す出さない・四隅・大きさを決める（変えるとすぐ保存）
// rootId：置き方の欄（タブごとに別の id。中の部品は data-og-list・data-og-status で探す）
// showToggle：false なら「出す出さない」を出さない（そのタブに「表示部に出す」が別にあるもの）
export async function initOverlayGames({gameId,gameIds=gameId?[gameId]:null,rootId='overlayGamesHost',showToggle=true}={}){
  const panel=document.getElementById(rootId),api=window.electronAPI?.overlayGames;if(!panel||!api)return;
  panel.hidden=false;
  const list=panel.querySelector('[data-og-list]'),status=panel.querySelector('[data-og-status]'),reset=panel.querySelector('[data-og-reset]');
  let revision=-1;
  async function run(action){
    status.textContent='';
    try{render(await action());}
    catch(error){status.textContent=String(error.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');}
  }
  function render(s){
    if(!s||s.revision<revision)return;revision=s.revision;
    list.replaceChildren();
    const games=gameIds?s.games.filter(g=>gameIds.includes(g.id)):s.games;
    for(const g of games){
      const row=document.createElement('div');row.className='overlay-games-row';
      const show=document.createElement('label'),box=document.createElement('input');box.type='checkbox';box.checked=g.show;
      box.addEventListener('change',()=>run(()=>api.set(g.id,{show:box.checked})));
      if(showToggle)show.append(box,` ${g.name}`);else show.textContent='場所と大きさ';
      const corner=document.createElement('select');corner.setAttribute('aria-label',`${g.name}の場所`);
      for(const c of s.corners){const o=new Option(c.name,c.id);o.selected=c.id===g.corner;corner.append(o);}
      corner.addEventListener('change',()=>run(()=>api.set(g.id,{corner:corner.value})));
      const size=document.createElement('select');size.setAttribute('aria-label',`${g.name}の大きさ`);
      for(const v of [50,75,100,125,150,200]){const o=new Option(`${v}%`,String(v));o.selected=v===g.scale;size.append(o);}
      if(![50,75,100,125,150,200].includes(g.scale))size.prepend(new Option(`${g.scale}%`,String(g.scale),true,true));
      size.addEventListener('change',()=>run(()=>api.set(g.id,{scale:Number(size.value)})));
      corner.disabled=size.disabled=!g.show;
      row.append(show,corner,size);list.append(row);
    }
  }
  reset?.addEventListener('click',()=>run(()=>api.reset()));
  const stop=api.onChanged(render);
  window.addEventListener('pagehide',()=>stop(),{once:true});
  render(await api.getState());
}

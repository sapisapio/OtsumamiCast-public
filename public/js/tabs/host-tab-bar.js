import {normalizeOrder,moveOrder,fitCount} from './host-tab-layout.mjs';

export function initHostTabBar(){
  const strip=document.querySelector('.host-tab-list');if(!strip||strip.dataset.ready)return;
  strip.dataset.ready='true';const nav=strip.parentElement,buttons=[...strip.querySelectorAll('.tab')],names=buttons.map(b=>b.dataset.tab);
  let order=normalizeOrder(window.appPrefs?.getItem('hostTabOrder'),names),frame=0,drag=null,suppressClick=false,disposed=false;
  // 初回だけ設定を先頭へ移す。その後のドラッグ順はそのまま復元する。
  if(window.appPrefs?.getItem('hostTabLayoutVersion')!=='settings-first-1'){
    if(names.includes('admin'))order=['admin',...order.filter(n=>n!=='admin')];
    window.appPrefs?.setItem('hostTabOrder',JSON.stringify(order));
    window.appPrefs?.setItem('hostTabLayoutVersion','settings-first-1');
  }
  const items=new Map();
  const more=document.createElement('button');more.type='button';more.className='host-tabs-more';more.textContent='▼';more.hidden=true;more.title='入りきらないタブを開く';more.setAttribute('aria-expanded','false');more.setAttribute('aria-controls','hostTabOverflow');
  const menu=document.createElement('div');menu.id='hostTabOverflow';menu.className='host-tab-overflow';menu.setAttribute('popover','auto');menu.setAttribute('role','dialog');menu.setAttribute('aria-label','その他のタブ（ドラッグで並べ替えできます）');
  const announcement=document.createElement('span');announcement.className='host-tabs-announcement';announcement.setAttribute('role','status');
  nav.insertBefore(more,nav.querySelector('.rv-tabs-toggle'));nav.append(menu,announcement);
  for(const button of buttons){
    const item=document.createElement('div');item.className='host-tab-item';item.dataset.tabItem=button.dataset.tab;
    item.append(button);items.set(button.dataset.tab,{item,button});
    item.title='クリックで開く・ドラッグで並べ替え（Alt＋矢印キーでも移動）';
    item.addEventListener('keydown',event=>{
      const delta={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1}[event.key];if(!event.altKey||!delta)return;event.preventDefault();
      const index=order.indexOf(button.dataset.tab),next=Math.max(0,Math.min(order.length-1,index+delta));if(index===next)return;
      order=moveOrder(order,button.dataset.tab,order[next],delta<0);save();layout();(button.disabled?item:button).focus();
    });
    item.addEventListener('pointerdown',event=>{
      if(event.button!==0||event.isPrimary===false)return;
      drag={source:button.dataset.tab,x:event.clientX,y:event.clientY,pointer:event.pointerId,active:false,target:null,before:true,owner:item,wasOpen:menu.matches(':popover-open')};
    });
  }
  function save(){window.appPrefs?.setItem('hostTabOrder',JSON.stringify(order));announcement.textContent='タブの順番を保存しました';}
  function positionMenu(){
    const r=more.getBoundingClientRect(),width=Math.min(280,document.documentElement.clientWidth-16);
    menu.style.width=width+'px';menu.style.left=Math.max(8,Math.min(r.right-width,document.documentElement.clientWidth-width-8))+'px';
    menu.style.top=Math.min(r.bottom+4,Math.max(8,innerHeight-90))+'px';menu.style.maxHeight=Math.max(70,Math.min(420,innerHeight-r.bottom-12))+'px';
  }
  function openMenu(focus=false){if(more.hidden)return;positionMenu();if(!menu.matches(':popover-open'))menu.showPopover();if(focus)menu.querySelector('.tab:not(:disabled)')?.focus();}
  function closeMenu(){if(menu.matches(':popover-open'))menu.hidePopover();}
  function layout(){
    if(disposed||drag?.active)return;
    const active=buttons.find(b=>b.classList.contains('active'));
    const eligible=order.filter(n=>{const {button}=items.get(n);return !button.hidden&&getComputedStyle(button).display!=='none';});
    // 測定用の複製は画面外に一時配置し、格納先の幅の影響を受けないようにする。
    const measure=document.createElement('div');measure.className='tabs host-tab-measure';measure.setAttribute('aria-hidden','true');
    for(const n of eligible){const clone=items.get(n).item.cloneNode(true);clone.hidden=false;clone.querySelectorAll('[id]').forEach(node=>node.removeAttribute('id'));measure.append(clone);}
    document.body.append(measure);const widths=[...measure.children].map(item=>item.getBoundingClientRect().width);measure.remove();
    more.hidden=true;let count=fitCount(widths,strip.getBoundingClientRect().width);
    if(count<eligible.length){
      more.hidden=false;more.classList.remove('active');more.textContent='▼';count=fitCount(widths,strip.getBoundingClientRect().width);
      if(active&&!eligible.slice(0,count).includes(active.dataset.tab)){more.textContent=active.textContent.trim()+' ▾';more.classList.add('active');count=fitCount(widths,strip.getBoundingClientRect().width);}
      else more.classList.remove('active');
    }else{more.classList.remove('active');closeMenu();}
    const shown=new Set(eligible.slice(0,count));
    for(const n of order){const {item,button}=items.get(n);item.hidden=!eligible.includes(n);const parent=shown.has(n)?strip:menu;if(item.parentElement!==parent||parent.lastElementChild!==item)parent.append(item);item.tabIndex=button.disabled?0:-1;button.title=button.title||button.textContent.trim();}
    if(menu.matches(':popover-open'))positionMenu();
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;layout();});}
  more.addEventListener('click',()=>{if(menu.matches(':popover-open'))closeMenu();else openMenu(true);});
  menu.addEventListener('toggle',()=>more.setAttribute('aria-expanded',String(menu.matches(':popover-open'))));
  menu.addEventListener('click',event=>{const button=event.target.closest('.tab');if(button&&!button.disabled){closeMenu();schedule();requestAnimationFrame(()=>more.hidden?button.focus():more.focus());}});
  function clearMarks(){for(const {item} of items.values())item.classList.remove('drop-before','drop-after','dragging');}
  function pointerMove(event){
    if(!drag||event.pointerId!==drag.pointer)return;
    if(!drag.active){if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<8)return;drag.active=true;try{drag.owner.setPointerCapture?.(event.pointerId);}catch{}openMenu();}
    event.preventDefault();clearMarks();drag.owner.classList.add('dragging');
    const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('.host-tab-item');
    if(!target||target===drag.owner){drag.target=null;return;}
    const rect=target.getBoundingClientRect(),vertical=target.parentElement===menu;drag.target=target.dataset.tabItem;drag.before=vertical?event.clientY<rect.top+rect.height/2:event.clientX<rect.left+rect.width/2;
    target.classList.add(drag.before?'drop-before':'drop-after');
  }
  function finish(event){
    if(!drag||event.pointerId!==drag.pointer)return;const done=drag;drag=null;clearMarks();
    if(done.active){suppressClick=true;setTimeout(()=>suppressClick=false,0);if(event.type==='pointerup'&&done.target){order=moveOrder(order,done.source,done.target,done.before);save();}if(!done.wasOpen)closeMenu();}
    schedule();
  }
  nav.addEventListener('click',event=>{if(suppressClick){event.preventDefault();event.stopImmediatePropagation();}},true);
  const observer=new ResizeObserver(schedule);observer.observe(nav);observer.observe(strip);
  const mutations=new MutationObserver(schedule);for(const button of buttons)mutations.observe(button,{attributes:true,attributeFilter:['class','style','hidden','disabled']});
  window.addEventListener('pointermove',pointerMove,{passive:false});window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',finish);
  window.addEventListener('otsumamiTabChanged',schedule);window.addEventListener('resize',schedule);
  const blur=()=>{if(drag){drag=null;clearMarks();closeMenu();schedule();}};window.addEventListener('blur',blur);
  window.addEventListener('pagehide',()=>{disposed=true;observer.disconnect();mutations.disconnect();cancelAnimationFrame(frame);window.removeEventListener('pointermove',pointerMove);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',finish);window.removeEventListener('otsumamiTabChanged',schedule);window.removeEventListener('resize',schedule);window.removeEventListener('blur',blur);},{once:true});
  layout();
}

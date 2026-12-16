// あそびタブの休憩・お知らせ（お試し機能）。文言と時間を選んで出す・下ろす、よく使う文言
export async function initBreakNotice(){
  const panel=document.getElementById('breakNoticeHost'),api=window.electronAPI?.breakNotice;if(!panel||!api)return;
  await import('../break-notice-view.js');panel.hidden=false;
  const $=id=>document.getElementById(id);
  const off=$('breakNoticeOff'),body=$('breakNoticeBody'),status=$('breakNoticeStatus'),input=$('breakNoticeText'),minutes=$('breakNoticeMinutes');
  const show=$('breakNoticeShow'),clear=$('breakNoticeClear'),onStream=$('breakNoticeOnStream'),addPreset=$('breakNoticeAddPreset'),presets=$('breakNoticePresets');
  const view=BreakNoticeView.create($('breakNoticePreview'));
  const buttons=[show,clear,onStream,addPreset];
  let revision=-1,last=null;
  function applyDisabled(){if(last)clear.disabled=!last.current;}

  function render(s){
    if(!s||s.revision<revision)return;revision=s.revision;last=s;
    off.hidden=s.enabled;body.hidden=!s.enabled;if(!s.enabled)return;
    view.render({enabled:!!s.current,revision:s.revision,notice:s.current});
    status.textContent=s.error||(s.current?(s.showOnStream?'出しています':'リスナー画面にだけ出しています'):'出していません');
    onStream.checked=s.showOnStream;
    presets.replaceChildren();
    for(const text of s.presets){
      const item=document.createElement('span');item.className='notice-preset';
      const pick=document.createElement('button');pick.type='button';pick.className='btn btn-small';pick.textContent=text;pick.title='文言に入れる';
      pick.addEventListener('click',()=>{input.value=text;input.focus();});
      const del=document.createElement('button');del.type='button';del.className='btn btn-small';del.textContent='×';del.title='よく使う文言から消す';
      del.addEventListener('click',()=>run(()=>api.action('remove',text)));
      item.append(pick,del);presets.append(item);
    }
    applyDisabled();
  }
  async function run(action){
    for(const b of buttons)b.disabled=true;
    try{render(await action());return true;}
    catch(error){status.textContent=String(error.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');return false;}
    finally{for(const b of buttons)b.disabled=false;applyDisabled();}
  }
  show.addEventListener('click',()=>run(()=>api.action('show',input.value,Number(minutes.value))));
  clear.addEventListener('click',()=>run(()=>api.action('clear')));
  onStream.addEventListener('change',()=>run(()=>api.action('showOnStream',onStream.checked)));
  addPreset.addEventListener('click',()=>run(()=>api.action('add',input.value)));
  input.addEventListener('keydown',event=>{if(event.key==='Enter')show.click();});

  const stop=api.onChanged(render);
  window.addEventListener('pagehide',()=>stop(),{once:true});
  render(await api.getState());
}

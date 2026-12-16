const tracks = ['blink','mouth'];
export function createExpressionEditor() {
  let config={}, values={blink:{frames:[],interval:4},mouth:{frames:[],duration:.3}}, view;
  let busy=false, micActive=false, readingActive=false, readingEvents=0;
  function updateSpeaking(){view?.setSpeaking(VcastMotion.mouthActive({mouth:values.mouth},micActive,readingActive));}
  const readingApi=window.electronAPI?.vcastReading;
  const unsubscribe=readingApi?.onChanged(state=>{readingEvents++;readingActive=!!state.active;updateSpeaking();});
  readingApi?.getState().then(state=>{if(readingEvents)return;readingActive=!!state.active;updateSpeaking();}).catch(()=>{});
  const message=document.getElementById('vcastExpressionMessage');
  const notify=text=>{message.textContent=text;};
  function preview(){
    if(view && !document.getElementById('vcastPreview').contains(view.container)){view.stop();view=null;}
    if(!view) {
      const node=document.createElement('div');document.getElementById('vcastPreview').replaceChildren(node);
      view=new VcastExpression.View(node,notify);
    }
    const size=document.getElementById('vcastSize').value;
    view.container.style.width=`${size}px`;view.container.style.height=`${size}px`;
    view.configure({...config,enabled:true,avatarImage:document.getElementById('vcastAvatarFile').dataset.imageData || '',...values}).then(updateSpeaking);
  }
  function render(kind){
    const list=document.getElementById(`vcast${kind}List`);list.replaceChildren();
    values[kind].frames.forEach((item,index)=>{
      const card=document.createElement('div');card.className='vcast-expression-card';
      const img=document.createElement('img');img.src=item.src;img.alt=`${index+1}枚目`;card.append(img);
      const name=document.createElement('div');name.className='small-text';name.textContent=`${index+1}. ${item.name || '表情画像'}`;name.title=name.textContent;card.append(name);
      for(const [label,offset] of [['←',-1],['→',1],['削除',0]]) {
        const button=document.createElement('button');button.type='button';button.textContent=label;
        button.setAttribute('aria-label',offset?`${index+1}枚目を${offset<0?'前':'後ろ'}へ`:`${index+1}枚目を削除`);
        button.disabled=busy || (offset!==0 && (index+offset<0 || index+offset>=values[kind].frames.length));
        button.addEventListener('click',()=>{if(offset){const a=values[kind].frames;[a[index],a[index+offset]]=[a[index+offset],a[index]];}else values[kind].frames.splice(index,1);notify('');render(kind);preview();});
        card.append(button);
      }
      list.append(card);
    });
  }
  for(const kind of tracks) {
    const input=document.getElementById(`vcast${kind}Files`);
    input.addEventListener('change',async()=>{
      busy=true;document.getElementById('saveVcastBtn').disabled=true;tracks.forEach(render);
      try {
        const added=[];
        if(values[kind].frames.length+input.files.length>16) throw Error('各設定は16枚までです');
        for(const file of input.files) {
          if(file.size>5*1024*1024) throw Error('表情画像は1枚5MB以下にしてください');
          const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});
          const decoded=await VcastExpression.decode(src);const animated=decoded.animated;decoded.close();
          added.push({src,name:file.name,animated});
        }
        const all=[...values[kind].frames,...added];
        if(all.some(x=>x.animated) && all.length!==1) throw Error('GIFなどのアニメーションは、既存画像を削除してから1個だけ登録してください');
        values[kind].frames=all;notify('');
      } catch(error){notify(error.message || '画像を読み込めませんでした');}
      finally{input.value='';busy=false;document.getElementById('saveVcastBtn').disabled=false;tracks.forEach(render);preview();}
    });
  }
  for(const [id,kind,key] of [['vcastBlinkInterval','blink','interval'],['vcastMouthDuration','mouth','duration']]) {
    document.getElementById(id).addEventListener('input',event=>{
      values[kind][key]=Number(event.target.value);document.getElementById(id+'Value').textContent=Number(event.target.value).toFixed(kind==='mouth'?2:1);preview();
    });
  }
  document.getElementById('vcastMouthSource').addEventListener('change',event=>{
    values.mouth.source=event.target.value;
    updateSpeaking();
  });
  document.getElementById('vcastBlinkTest').addEventListener('click',()=>view?.blink());
  window.addEventListener('otsumamiTabChanged',event=>{
    if(event.detail?.tabName==='vcast') preview();
    else {view?.stop();view=null;}
  });
  window.addEventListener('pagehide',()=>{unsubscribe?.();view?.stop();});
  return {
    setConfig(next){view?.stop();view=null;config=next;for(const kind of tracks){values[kind]={...values[kind],...next[kind],frames:(next[kind]?.frames || []).map(x=>({...x}))};render(kind);}
      for(const [id,kind,key] of [['vcastBlinkInterval','blink','interval'],['vcastMouthDuration','mouth','duration']]){document.getElementById(id).value=values[kind][key];document.getElementById(id+'Value').textContent=values[kind][key].toFixed(kind==='mouth'?2:1);}document.getElementById('vcastMouthSource').value=values.mouth.source || 'mic';preview();},
    getValue(){return structuredClone(values);},
    setBase(){notify('');view?.stop();view=null;preview();},
    setSize(){preview();},
    setSpeaking(active){micActive=active;updateSpeaking();},
    hasMouth(){return !!values.mouth.frames.length;},
    isBusy(){return busy;}
  };
}

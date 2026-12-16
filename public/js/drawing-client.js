// 入室の前に必要なのは、配信者が受付を開いているかどうかだけ。
window.addEventListener('websocket-message', ({ detail }) => {
  if (detail?.type === 'drawing-event' && ['meta', 'reset'].includes(detail.event.kind)) {
    window.lastDrawingState = detail.event;
  }
});

// ペイント風の道具の帯（道具・太さ・前面背面・戻す進む／色1色2・パレット・最近の色・色の編集）。
// 全体お絵かきとお絵かきスタンプで同じ形を使う。
window.DrawingToolbar = (function () {
  const TOOL_NAMES = { pen:'ペン', eraser:'消しゴム', fill:'バケツ', eyedropper:'スポイト' };
  const ICONS = {
    pen:'<path d="M4 20l1-5L16 4l4 4L9 19z"/><path d="M14 6l4 4"/>',
    eraser:'<path d="M8 20h12"/><path d="M3 14l9-9 7 7-8 8H8z"/><path d="M8 9l7 7"/>',
    fill:'<path d="M5 11l7-7 7 7-7 7z"/><path d="M5 11h14"/><path d="M20 15c0 2-1 3-1.5 3S17 17 17 15c0-1 1.5-3 1.5-3S20 14 20 15z"/>',
    eyedropper:'<path d="M14 4l6 6"/><path d="M17 3l4 4-3 3-4-4z"/><path d="M14 8l-9 9-1 3 3-1 9-9"/>'
  };
  const KEYS = { pen:'B', eraser:'E', fill:'G', eyedropper:'I' };
  const HEX = /^#[0-9a-f]{6}$/;
  // 「最近」は選んだ色の履歴（パレット・スポイト・色の編集のどれでも）。全体お絵かきとスタンプで別に覚える。
  function recentColors(key, allowed) {
    const storageKey = 'otsumami.drawing.recentColors.' + key;
    let list = [];
    try { const saved = JSON.parse(localStorage.getItem(storageKey) || '[]'); if (Array.isArray(saved)) list = saved.filter(allowed).slice(0, 10); } catch {}
    return {
      get list() { return list; },
      remember(color) {
        if (list[0] === color) return false;
        list = [color, ...list.filter(c => c !== color)].slice(0, 10);
        try { localStorage.setItem(storageKey, JSON.stringify(list)); } catch {}
        return true;
      }
    };
  }
  const element = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  };
  const group = (caption, body, extra = '') => element('div', { class:'paint-group ' + extra }, [body, element('div', { class:'paint-cap', text:caption })]);

  // exact：お絵かきスタンプのように、選んだ色をそのまま使う（共有の約250色へ寄せない）。
  function create(container, { layers = false, exact = false, onChange = () => {}, onUndo = () => {}, onRedo = () => {} } = {}) {
    const allowed = color => typeof color === 'string' && (exact ? HEX.test(color) : DrawingPixels.colorIndex.has(color));
    const recent = recentColors(exact ? 'personal' : 'shared', allowed);
    const state = { tool:'pen', previous:'pen', colors:['#222222', '#ffffff'], sizes:{ pen:5, eraser:20 }, layer:1 };
    container.textContent = '';
    const top = element('div', { class:'paint-row' }), bottom = element('div', { class:'paint-row paint-colors' });
    container.append(top, bottom);

    // 道具
    const toolButtons = {};
    const tools = element('div', { class:'paint-body', role:'group', 'aria-label':'道具' });
    for (const tool of ['pen', 'eraser', 'fill', 'eyedropper']) {
      const button = element('button', { type:'button', class:'paint-tool', 'aria-pressed':'false', title:`${TOOL_NAMES[tool]}（${KEYS[tool]}）` },
        [element('span', { html:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ICONS[tool]}</svg>` }), element('span', { text:TOOL_NAMES[tool] })]);
      button.addEventListener('click', () => setTool(tool));
      toolButtons[tool] = button;
      tools.append(button);
    }
    top.append(group('道具', tools));

    // 太さ（選んでいる道具の太さ。ペンと消しゴムで別々に覚える）
    const dot = element('span', { class:'paint-dot' });
    const range = element('input', { type:'range', min:String(DrawingPixels.minWidth), max:String(DrawingPixels.maxWidth), 'aria-label':'太さ' });
    const output = element('output', { class:'paint-size-value' });
    range.addEventListener('input', () => { const key = sizeKey(); if (key) state.sizes[key] = Number(range.value); refresh(); });
    top.append(group('太さ', element('div', { class:'paint-body paint-size' }, [element('span', { class:'paint-dot-box' }, [dot]), element('div', {}, [range, element('br'), output])])));

    // 前面・背面（全体お絵かきだけ）
    const layerButtons = {};
    if (layers) {
      const body = element('div', { class:'paint-body paint-layers', role:'group', 'aria-label':'描く面' });
      for (const [layer, name, title] of [[2, '前面', '背面の上に重なります'], [1, '背面', '前面の下に隠れます']]) {
        const button = element('button', { type:'button', class:'paint-layer', 'aria-pressed':'false', title, text:name });
        button.addEventListener('click', () => { state.layer = layer; refresh(); });
        layerButtons[layer] = button;
        body.append(button);
      }
      top.append(group('レイヤー', body, 'paint-push'));
    }

    // 戻す・進む
    const undo = element('button', { type:'button', class:'paint-step', title:'戻す（Ctrl+Z）', text:'↶ 戻す' });
    const redo = element('button', { type:'button', class:'paint-step', title:'進む（Ctrl+Y）', text:'↷ 進む' });
    undo.addEventListener('click', () => onUndo());
    redo.addEventListener('click', () => onRedo());
    top.append(group('操作', element('div', { class:'paint-body paint-steps' }, [undo, redo]), layers ? '' : 'paint-push'));

    // 色1・色2
    const first = element('button', { type:'button', class:'paint-swatch paint-first', title:'色1：左ボタンで描く色', 'aria-label':'色1' });
    const second = element('button', { type:'button', class:'paint-swatch paint-second', title:'色2：右ボタンで描く色', 'aria-label':'色2' });
    const swap = element('button', { type:'button', class:'paint-swap', title:'色1と色2を入れ替え（X）', 'aria-label':'色1と色2を入れ替え', text:'⇄' });
    swap.addEventListener('click', () => swapColors());
    first.addEventListener('click', () => openEditor(0));
    second.addEventListener('click', () => openEditor(1));

    // パレット（左クリックで色1、右クリックで色2）
    const chips = [];
    const chip = (color, label, parent) => {
      const button = element('button', { type:'button', class:'paint-chip', title:label ? `${label}（${color}）` : color, 'aria-label':label || color });
      button.style.setProperty('--chip', color);
      button.dataset.color = color;
      button.addEventListener('click', () => pickColor(0, color));
      button.addEventListener('contextmenu', event => { event.preventDefault(); pickColor(1, color); });
      parent.append(button);
      chips.push(button);
    };
    const grays = element('div', { class:'paint-grays' }), hues = element('div', { class:'paint-hues' });
    for (const [color, name] of DrawingPixels.palette.grays) chip(color, name, grays);
    for (const [name, dark, middle, light] of DrawingPixels.palette.hues) {
      chip(dark, '濃い' + name, hues); chip(middle, name, hues); chip(light, '淡い' + name, hues);
    }
    const recentRow = element('div', { class:'paint-recent' });
    function renderRecent() {
      for (const old of recentRow.querySelectorAll('.paint-chip')) chips.splice(chips.indexOf(old), 1);
      recentRow.textContent = '';
      recentRow.append(element('small', { text:'最近' }));
      for (let i = 0; i < 10; i++) {
        if (recent.list[i]) chip(recent.list[i], '', recentRow);
        else recentRow.append(element('span', { class:'paint-empty' }));
      }
      refresh();
    }
    const editButton = element('button', { type:'button', class:'paint-edit' }, [element('span', { class:'paint-rainbow' }), element('span', { text:'色の編集' })]);
    editButton.addEventListener('click', () => openEditor(0));
    bottom.append(group('色（左クリック＝色1、右クリック＝色2）', element('div', { class:'paint-body paint-color-body' }, [
      element('div', { class:'paint-fgbg' }, [first, second, swap]),
      element('div', {}, [element('div', { class:'paint-palette' }, [grays, hues]), recentRow]),
      editButton
    ]), 'paint-wide'));

    // 色の編集（好きな色を選ぶと、共有できる約250色のうち一番近い色で描く）
    const picker = element('hex-color-picker');
    const chosen = element('span', { class:'paint-mini' }), drawn = element('span', { class:'paint-mini' });
    const drawnRow = element('div', { class:'paint-pop-row' }, [element('span', { text:'実際に描く色' }), drawn]);
    const hexInput = element('input', { type:'text', class:'paint-hex', maxlength:'7', 'aria-label':'色の16進数' });
    const drawnCode = element('code');
    const cancel = element('button', { type:'button', class:'paint-pop-button', text:'やめる' });
    const ok = element('button', { type:'button', class:'paint-pop-button primary' });
    const popover = element('div', { class:'paint-pop', role:'dialog', 'aria-label':'色の編集', hidden:'' }, [
      picker,
      element('div', { class:'paint-pop-row' }, [element('span', { text:'選んだ色' }), chosen, hexInput]),
      drawnRow,
      element('div', { class:'paint-pop-buttons' }, [cancel, ok])
    ]);
    bottom.querySelector('.paint-wide').append(popover);
    drawnRow.append(drawnCode);
    drawnRow.hidden = exact;
    let editing = 0, nearest = null;
    function preview(color) {
      nearest = exact ? (HEX.test(color) ? color : null) : DrawingPixels.nearest(color);
      if (!nearest) return;
      chosen.style.background = color;
      drawn.style.background = nearest;
      drawnCode.textContent = nearest;
      if (document.activeElement !== hexInput) hexInput.value = color;
    }
    function openEditor(slot) {
      editing = slot;
      ok.textContent = slot ? '色2にする' : '色1にする';
      popover.hidden = false;
      picker.color = state.colors[slot];
      preview(state.colors[slot]);
    }
    const closeEditor = () => { popover.hidden = true; };
    picker.addEventListener('color-changed', event => preview(event.detail.value));
    hexInput.addEventListener('input', () => {
      const value = hexInput.value.trim();
      if (/^#[0-9a-f]{6}$/i.test(value)) { picker.color = value; preview(value.toLowerCase()); }
    });
    cancel.addEventListener('click', closeEditor);
    ok.addEventListener('click', () => { if (nearest) pickColor(editing, nearest); closeEditor(); });
    popover.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); closeEditor(); } });
    document.addEventListener('pointerdown', event => {
      if (!popover.hidden && !popover.contains(event.target) && !event.target.closest?.('.paint-edit,.paint-swatch')) closeEditor();
    });

    function sizeKey() { return state.tool === 'eraser' ? 'eraser' : state.tool === 'pen' ? 'pen' : null; }
    function setTool(tool) {
      if (!TOOL_NAMES[tool]) return;
      if (tool !== 'eyedropper') state.previous = tool;
      state.tool = tool;
      refresh();
    }
    function setColor(slot, color) {
      if (!allowed(color)) return;
      state.colors[slot] = color;
      refresh();
    }
    // 人が選んだ色は「最近」にも残す。
    function pickColor(slot, color) {
      if (!allowed(color)) return;
      state.colors[slot] = color;
      if (recent.remember(color)) renderRecent(); else refresh();
    }
    function swapColors() { state.colors.reverse(); refresh(); }
    function resize(step) {
      const key = sizeKey();
      if (!key) return;
      state.sizes[key] = Math.max(DrawingPixels.minWidth, Math.min(DrawingPixels.maxWidth, state.sizes[key] + step));
      refresh();
    }
    function setSteps(canUndo, canRedo) { undo.disabled = !canUndo; redo.disabled = !canRedo; }
    function refresh() {
      for (const [tool, button] of Object.entries(toolButtons)) button.setAttribute('aria-pressed', String(tool === state.tool));
      for (const [layer, button] of Object.entries(layerButtons)) button.setAttribute('aria-pressed', String(Number(layer) === state.layer));
      const key = sizeKey(), size = state.sizes[key ?? state.previous] ?? state.sizes.pen;
      range.disabled = !key;
      range.value = String(size);
      output.textContent = size + ' px';
      dot.style.width = dot.style.height = Math.min(size, 44) + 'px';
      first.style.setProperty('--chip', state.colors[0]);
      second.style.setProperty('--chip', state.colors[1]);
      for (const button of chips) button.classList.toggle('is-first', button.dataset.color === state.colors[0]);
      onChange(state);
    }
    // マウスの右ボタンで描くときは色2。消しゴムは色を使わない。
    function brush(slot = 0) {
      const tool = state.tool;
      return { tool, color:tool === 'eraser' ? '#ffffff' : state.colors[slot], width:state.sizes[tool === 'eraser' ? 'eraser' : 'pen'],
        ...(layers ? { layer:state.layer } : {}) };
    }
    function handleKey(event) {
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (key === 'z' && !event.shiftKey) { onUndo(); return true; }
        if (key === 'y' || (key === 'z' && event.shiftKey)) { onRedo(); return true; }
        return false;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return false;
      const tool = { b:'pen', e:'eraser', g:'fill', i:'eyedropper' }[key];
      if (tool) { setTool(tool); return true; }
      if (key === 'x') { swapColors(); return true; }
      if (event.key === '[' || event.key === ']') { resize(event.key === ']' ? 2 : -2); return true; }
      if (event.key === 'Escape' && !popover.hidden) { closeEditor(); return true; }
      return false;
    }
    renderRecent();
    return { state, brush, setTool, setColor:pickColor, setSteps, handleKey, refresh, toolName:() => TOOL_NAMES[state.tool], returnFromPicker:() => setTool(state.previous) };
  }
  return { create };
})();

window.initDrawingClient=function(){
  const panel=document.getElementById('drawingListener');if(!panel||panel.dataset.ready)return;panel.dataset.ready='true';panel.hidden=false;
  const $=id=>document.getElementById(id),shared=$('drawingCanvas'),sharedBoard=DrawingBoard.createShared(shared,$('drawingUpperCover'));
  const sharedPreview=$('drawingPreview'),status=$('drawingStatus'),personalStatus=$('personalStatus');
  let current={enabled:false,epoch:0,version:-1,stampsAllowed:false,...window.lastDrawingState},mode='shared',entered=false,watching=false,ready=false,lastSocket=null,needsSync=true,lastPoll=0,cooldown=0,nextGesture=0,pending=null;
  // 「進む」で戻せる数。サーバーが自分の操作に付ける印で数える。
  let sharedRedo=0;
  // お絵かきスタンプはこのブラウザの中だけで描き、完成した画像を送る時だけ通信する。
  let local=null;
  local=DrawingLocal.create({canvas:$('personalCanvas'),toolbar:$('personalToolbar'),statusbar:$('personalStatusbar'),cursor:$('personalCursor'),notice:$('personalNotice'),onChange:()=>update()});
  const STAMP_LIMIT=240000;
  const socket=()=>window.state?.ws;lastSocket=socket();
  const roomButton=$('drawingRoomButton'), roomContent=$('drawingRoomContent');
  function send(action,extra={}){const ws=socket();if(ws?.readyState!==1||ws.bufferedAmount>=65536)return false;ws.send(JSON.stringify({type:'drawing',action,...extra}));return true;}
  const active=()=>document.querySelector('#drawingTab.active')&&!document.hidden;
  const want=()=>entered&&!!active()&&mode==='shared'&&current.enabled;
  const previewTimers = new Map();
  const cover = $('drawingUpperCover');
  function clearPreview(c) {
    clearTimeout(previewTimers.get(c));
    previewTimers.delete(c);
    c.getContext('2d').clearRect(0,0,c.width,c.height);
    if (c === sharedPreview) cover.hidden = true;
  }
  function cancel(){if(pending){clearPreview(pending.preview);pending=null;}}
  // 区間全体から均等に選び、始点と終点を必ず残す。
  function sample(points, limit) {
    if (points.length <= limit) return points;
    return Array.from({ length:limit }, (_, i) => points[Math.round(i*(points.length-1)/(limit-1))]);
  }
  const toolbars={personal:local.toolbar};
  function update(){
    if(!local)return;
    roomButton.disabled=!entered&&(!current.enabled||socket()?.readyState!==1);
    shared.style.pointerEvents=current.enabled&&watching&&ready?'auto':'none';
    $('personalStamp').disabled=!current.stampsAllowed||!socket()||socket().readyState!==1||Date.now()<cooldown||!local.hasContent()||local.busy();
    toolbars.shared?.setSteps(ready&&watching&&current.enabled,ready&&watching&&current.enabled&&sharedRedo>0);
    $('drawingWho').textContent=entered&&current.watchers?`参加中：${current.watchers}人`:'';
    personalStatus.textContent=`自分だけのキャンバス。描いている間は何も送りません。${current.stampsAllowed?'完成したらスタンプ送信できます。':'配信者がスタンプ送信を許可すると送れます。'}`;
  }
  function sharedStatus() {
    if (!current.enabled) status.textContent = '全体お絵かきは停止中です。';
    else if (!entered) status.textContent = '共有の絵を見る・描くには入室してください。';
    else if (!ready) status.textContent = '共有の絵を読み込み中…';
    else status.textContent = `全員で描くキャンバス。直近${current.undoLimit || 5}操作のうち自分の操作を戻す・進むことができます。`;
  }

  function setEntered(value) {
    entered = value;
    roomContent.hidden = !value;
    roomButton.textContent = value ? '退室する' : '入室する';
    roomButton.classList.toggle('leave', value);
    roomButton.setAttribute('aria-expanded', String(value));
    if (!value) {
      if (pending) cancel();
      sharedBoard.reset();
      ready = false;
      sharedRedo = 0;
    }
  }

  roomButton.addEventListener('click', () => {
    if (!entered && (!current.enabled || socket()?.readyState !== 1)) return;
    setEntered(!entered);
    updateWatch();
    sharedStatus();
  });
  function updateWatch() {
    const next = want();
    if (next !== watching && send('watch', { watch: next })) {
      watching = next;
      ready = false;
      needsSync = next;
      lastPoll = Date.now();
    }
    update();
  }

  function flush() {
    const p=pending;
    if(!p||!p.points.length)return;
    const points=sample(p.anchor ? [p.anchor,...p.points] : p.points,32);
    const stroke={...p.brush,points};
    if(!send('stroke',{epoch:current.epoch,gesture:p.gesture,stroke})) {
      status.textContent='通信待ちです。少し待って描き直してください。';
      cancel();
      return;
    }
    p.anchor=points.at(-1);
    p.points=[];
    p.lastSent=Date.now();
  }

  function position(canvas,e){
    const r=canvas.getBoundingClientRect();
    const scaleX=canvas.width/r.width,scaleY=canvas.height/r.height;
    return [
      Math.round(Math.max(0,Math.min(canvas.width,(e.clientX-r.left)*scaleX))),
      Math.round(Math.max(0,Math.min(canvas.height,(e.clientY-r.top)*scaleY)))
    ];
  }

  // 全体お絵かきのキャンバス。
  function install(canvas,preview) {
    const surface=canvas.parentElement, cursor=$('drawingCursor'), statusbar=$('drawingStatusbar');
    const board=sharedBoard;
    let hover=null,where='-',toolbar=null;
    const bar=document.createElement('span');statusbar.append(bar);
    function showStatus(state){
      const size=state.sizes[state.tool==='eraser'?'eraser':'pen'];
      if(!toolbar)return;
      bar.textContent=`位置 ${where}　道具 ${toolbar.toolName()}　太さ ${['pen','eraser'].includes(state.tool)?size+' px':'-'}　描く面 ${state.layer===2?'前面':'背面'}`;
    }
    toolbar=DrawingToolbar.create($('drawingToolbar'),{layers:true,
      onChange:state=>{showStatus(state);displayCursor(hover);},
      onUndo:undo,onRedo:redo});
    toolbars.shared=toolbar;
    function displayCursor(event) {
      if(!toolbar)return;
      const brush=pending?.canvas===canvas ? pending.brush : toolbar.brush();
      const rect=canvas.getBoundingClientRect();
      const inside=!!event&&event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom;
      const visible=inside&&event.pointerType!=='touch'&&['pen','eraser'].includes(brush.tool);
      surface.classList.toggle('has-brush-cursor',visible);
      surface.classList.toggle('is-picking',inside&&!visible);
      cursor.hidden=!visible;
      if(!visible)return;
      cursor.dataset.tool=brush.tool;
      cursor.style.left=(event.clientX-rect.left)+'px';
      cursor.style.top=(event.clientY-rect.top)+'px';
      cursor.style.width=(brush.width*rect.width/canvas.width)+'px';
      cursor.style.height=(brush.width*rect.height/canvas.height)+'px';
    }
    // スポイトで拾った色は、押したボタンに合わせて色1か色2へ入れ、スポイトの道具なら元の道具へ戻す。
    function eyedropper(event,slot){
      const [x,y]=position(canvas,event),color=board.pick(x,y);
      if(!color){status.textContent='透明な所の色は拾えません。';return;}
      toolbar.setColor(slot,color);
      if(toolbar.state.tool==='eyedropper')toolbar.returnFromPicker();
    }
    canvas.addEventListener('contextmenu',e=>e.preventDefault());
    canvas.addEventListener('pointerenter',e=>{hover=e;displayCursor(e);});
    canvas.addEventListener('pointerleave',()=>{hover=null;where='-';displayCursor(null);showStatus(toolbar.state);});

    canvas.addEventListener('pointerdown',e=>{
      if(pending||(e.button!==0&&e.button!==2)||!current.enabled||!ready||!watching)return;
      e.preventDefault();
      const slot=e.button===2?1:0;
      if(toolbar.state.tool==='eyedropper'||e.altKey){eyedropper(e,slot);return;}
      canvas.focus({preventScroll:true});
      clearPreview(preview);
      const brush=toolbar.brush(slot),point=position(canvas,e);
      pending={canvas,preview,id:e.pointerId,
        gesture:Date.now().toString(36)+'-'+(++nextGesture),brush,points:[point],anchor:null,last:point,lastSent:Date.now()};
      try{canvas.setPointerCapture(e.pointerId);}catch{}
      if(brush.tool==='fill'){flush();cancel();update();return;}
      cover.hidden=brush.layer!==1;preview.classList.toggle('erasing',brush.tool==='eraser');
      DrawingBoard.line(preview,{...brush,tool:'pen',points:[point]});
      update();
    });

    function addPoint(p,event){
      const point=position(canvas,event);
      if(point[0]===p.last[0]&&point[1]===p.last[1])return;
      DrawingBoard.line(preview,{...p.brush,tool:'pen',points:[p.last,point]});
      p.points.push(point);
      p.last=point;
      if(p.points.length>=96)p.points=sample(p.points,48);
    }
    canvas.addEventListener('pointermove',e=>{
      hover=e;
      displayCursor(e);
      const [x,y]=position(canvas,e);where=`${x}, ${y}`;showStatus(toolbar.state);
      const p=pending;
      if(!p||p.canvas!==canvas||e.pointerId!==p.id)return;
      e.preventDefault();
      const events=e.getCoalescedEvents?.();
      for(const pointEvent of events?.length?events:[e]){
        if(pending!==p)break;
        addPoint(p,pointEvent);
      }
      if(pending===p&&Date.now()-p.lastSent>=80)flush();
    });
    function finish(e){
      const p=pending;
      if(!p||p.canvas!==canvas||p.id!==e.pointerId)return;
      if(e.type==='pointerup') addPoint(p,e);
      if(pending===p)flush();
      if(pending===p){
        pending=null;
        previewTimers.set(preview,setTimeout(()=>clearPreview(preview),160));
      }
      displayCursor(hover);
      update();
    }
    for(const name of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(name,finish);
    toolbar.refresh();
  }
  function undo(){
    if(pending)return;
    if(ready&&watching)send('undo',{epoch:current.epoch});
    update();
  }
  function redo(){
    if(pending)return;
    if(ready&&watching&&sharedRedo>0)send('redo',{epoch:current.epoch});
    update();
  }
  install(shared,sharedPreview);
  $('personalClear').onclick=()=>local.clear();
  $('personalStamp').onclick=()=>{
    if($('personalStamp').disabled)return;
    const image=local.toImage(STAMP_LIMIT);
    if(!image){$('personalNotice').textContent='絵のデータが大きすぎて送れません。細かい模様を減らしてください。';return;}
    if(send('stamp',{image})){cooldown=Date.now()+10000;$('personalNotice').textContent='送信中…';update();}
    else $('personalNotice').textContent='通信待ちです。少し待ってから送ってください。';
  };
  document.addEventListener('keydown',e=>{
    if(!active()||e.target.closest?.('input,textarea,select,[contenteditable="true"]'))return;
    if(mode==='shared'&&!entered)return;
    if(toolbars[mode==='personal'?'personal':'shared']?.handleKey(e))e.preventDefault();
  });
  for(const button of document.querySelectorAll('[data-drawing-mode]'))button.onclick=()=>{if(pending)flush();cancel();mode=button.dataset.drawingMode;if(mode!=='shared'&&entered)setEntered(false);for(const b of document.querySelectorAll('[data-drawing-mode]'))b.setAttribute('aria-pressed',String(b===button));$('sharedDrawingSection').hidden=mode!=='shared';$('personalDrawingSection').hidden=mode!=='personal';updateWatch();};
  function receive(e){
    if(socket()!==lastSocket){lastSocket=socket();watching=false;ready=false;needsSync=true;lastPoll=0;if(entered)setEntered(false);}
    if (e.kind === 'notice') {
      if (entered && watching && e.watching === false) {
        watching = false;
        setEntered(false);
        update();
      }
      if (mode === 'personal') $('personalNotice').textContent = e.text;
      else status.textContent = e.text;
      return;
    }
    const previous=current;current={...current,...e};
    if(e.kind==='reset'||previous.epoch!==e.epoch){sharedBoard.reset();if(pending)cancel();ready=false;needsSync=true;sharedRedo=0;}
    if(e.mine){if(e.kind==='stroke')sharedRedo=0;else if(e.kind==='undo')sharedRedo=Math.min(current.undoLimit||5,sharedRedo+1);else if(e.kind==='redo')sharedRedo=Math.max(0,sharedRedo-1);}
    if (e.watching === false && watching) {
      watching = false;
      setEntered(false);
    }
    if(e.kind==='snapshot'&&entered&&watching){sharedBoard.reset(e.patch,e.upper);if(pending)cancel();ready=true;needsSync=false;}
    else if(['stroke','undo','redo'].includes(e.kind)&&entered&&watching){if(ready&&e.version===previous.version+1)sharedBoard.receive(e);else if(e.version!==previous.version){needsSync=true;ready=false;}}
    else if(e.kind==='meta'&&ready&&e.version!==previous.version){needsSync=true;ready=false;}
    if (!current.enabled) {
      watching = false;
      if (entered) setEntered(false);
    }
    sharedStatus();updateWatch();
  }
  window.addEventListener('websocket-message',e=>{if(e.detail?.type==='drawing-event')receive(e.detail.event);if(['roomClosed','banned'].includes(e.detail?.type)){current.enabled=false;current.stampsAllowed=false;watching=false;setEntered(false);update();sharedStatus();}});
  window.addEventListener('otsumamiTabChanged',({detail})=>{if(pending)flush();cancel();if(detail?.tabName!=='drawing'&&entered)setEntered(false);updateWatch();sharedStatus();});
  const timer=setInterval(()=>{
    const ws=socket();if(ws?.readyState!==1){if(lastSocket){current.enabled=false;current.stampsAllowed=false;watching=false;lastSocket=null;setEntered(false);sharedStatus();}update();return;}
    if(ws!==lastSocket){lastSocket=ws;watching=false;needsSync=true;lastPoll=0;if(entered){setEntered(false);sharedStatus();}}
    updateWatch();
    if(watching&&Date.now()-lastPoll>3000){send('state',{epoch:needsSync?0:current.epoch,version:needsSync?-1:current.version});lastPoll=Date.now();}
    if(pending&&pending.points.length&&Date.now()-pending.lastSent>=80)flush();update();
  },80);
  function blur(){if(pending){flush();cancel();}updateWatch();}
  window.addEventListener('blur',blur);document.addEventListener('visibilitychange',blur);
  window.addEventListener('pagehide',()=>{cancel();send('watch',{watch:false});clearInterval(timer);},{once:true});
  sharedStatus();updateWatch();
};

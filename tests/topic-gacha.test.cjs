// トークデッキの抽選、投稿受付、保存、操作権限
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {TopicGacha,LIMITS,BUILTIN}=require('../server/topic-gacha');
const {CATEGORIES}=require('../server/topic-list');
const {registerTopicGacha}=require('../ipc/topic-gacha-handlers');

function fixture(opts={}){
  let hosting=true;
  const messages=[];const manager={clients:new Map(),hasHost:()=>hosting,normalizeAddress:ip=>ip.replace(/^::ffff:/,''),sendTo:(ws,m)=>messages.push({ws,...m})};
  const gacha=new TopicGacha(manager,opts);
  const viewer=(ip='192.0.2.20')=>{const ws={readyState:1,bufferedAmount:0,_socket:{remoteAddress:ip}};manager.clients.set(ws,{role:'viewer'});return ws;};
  return {gacha,manager,messages,viewer,setHost:value=>{hosting=value;gacha.refreshHosting();},last:ws=>messages.filter(m=>m.ws===ws).at(-1)?.state};
}

test('用意した話題は500件以上で、10のカテゴリに分かれ、同じものや長すぎるものが無い',()=>{
  assert.ok(BUILTIN.size>=500);assert.equal(CATEGORIES.length,10);
  const texts=[...BUILTIN.values()].map(t=>t.text);assert.equal(new Set(texts).size,texts.length);
  assert.ok(texts.every(t=>[...t].length<=LIMITS.text&&t.trim()===t));
});

test('オフの間は引けず、リスナーにも配信の画面にも何も見せない',async()=>{
  const f=fixture();const ws=f.viewer();
  await assert.rejects(f.gacha.draw(),/スイッチを有効/);
  f.gacha.handle(ws,{action:'state'});assert.equal(f.last(ws).enabled,false);
  f.gacha.setEnabled(true);await f.gacha.draw();f.gacha.setEnabled(false);
  assert.equal(f.gacha.publicSnapshot().enabled,false);assert.equal(f.last(ws).enabled,false);
});

test('引いた話題はリスナーに届き、配信の画面には出すと決めたときだけ渡す',async()=>{
  const f=fixture();f.gacha.setEnabled(true);const ws=f.viewer();
  await f.gacha.draw();const topic=f.last(ws).topic;assert.ok(topic.text&&topic.category);
  assert.equal(f.gacha.publicSnapshot({stream:true}).enabled,false);
  await f.gacha.setShowOnStream(true);assert.equal(f.gacha.publicSnapshot({stream:true}).topic.text,topic.text);
  await f.gacha.clear();assert.equal(f.last(ws).enabled,false);
  // リスナーからは引けない（状態の取り直しだけ。1秒に1回）
  const before=f.messages.length;f.gacha.handle(ws,{action:'draw'});f.gacha.handle(ws,{action:'state'});f.gacha.handle(ws,{action:'state'});
  assert.equal(f.messages.length,before+1);assert.equal(f.gacha.current,null);
});

test('重複防止がオンなら全530件を一度ずつ出し、オフなら再び同じ話題を引ける', async () => {
  const {gacha}=fixture({random:()=>0});
  gacha.setEnabled(true);
  const seen=new Set();
  for(let i=0;i<530;i++){
    await gacha.draw();
    seen.add(gacha.current.id);
  }
  assert.equal(seen.size,530);
  assert.equal(gacha.hostSnapshot().remaining,0);
  await assert.rejects(gacha.draw(),/履歴をリセット/);
  await gacha.setAvoidRepeats(false);
  await gacha.draw();
  const first=gacha.current.id;
  await gacha.draw();
  assert.equal(gacha.current.id,first);
  await gacha.setAvoidRepeats(true);
  await assert.rejects(gacha.draw(),/履歴をリセット/);
  gacha.resetDrawn();
  assert.equal(gacha.hostSnapshot().remaining,530);
});

test('カテゴリのオンとオフ、抽選から外した話題を戻す', async () => {
  const {gacha}=fixture({random:()=>0});
  gacha.setEnabled(true);
  for(const c of CATEGORIES)await gacha.setCategory(c.id,false);
  await assert.rejects(gacha.draw(),/出せる話題がありません/);
  await gacha.setCategory('season',true);
  await gacha.draw();
  const id=gacha.current.id;
  await gacha.hideCurrent();
  assert.ok(!gacha.pool().some(t=>t.id===id));
  await gacha.restoreHidden();
  assert.ok(gacha.pool().some(t=>t.id===id));
  await assert.rejects(gacha.setCategory('__proto__',true));
});

test('投稿は配信者の承認待ちになり、IPは個別に求めたときだけ返す', async () => {
  let now=0;
  const {gacha,viewer,last,messages}=fixture({now:()=>now});
  const ws=viewer('::ffff:192.0.2.20');
  const another=viewer('192.0.2.20');
  gacha.setEnabled(true);
  const submit=(socket,text)=>gacha.handle(socket,{action:'submit',text,ip:'203.0.113.11'});
  submit(ws,'送れない話題');
  assert.equal(messages.at(-1).ok,false);
  await gacha.setAccepting(true);
  assert.equal(last(ws).accepting,true);
  submit(ws,'好きな季節は？');
  const pending=gacha.hostSnapshot().submissions;
  assert.equal(pending.length,1);
  assert.equal(pending[0].ip,undefined);
  assert.equal(gacha.submissionIp(pending[0].id),'192.0.2.20');
  assert.equal(gacha.publicSnapshot().topic,undefined);
  submit(another,'連投');
  assert.equal(messages.at(-1).ok,false);
  now+=LIMITS.submitInterval;
  submit(ws,'もう一つ');
  const second=gacha.hostSnapshot().submissions[1];
  gacha.resolveSubmission(second.id,false);
  assert.equal(gacha.current,null);
  gacha.resolveSubmission(pending[0].id,true);
  assert.equal(gacha.hostSnapshot().submissions.length,0);
  assert.equal(gacha.submissionIp(pending[0].id),null);
  assert.equal(last(ws).topic.text,pending[0].text);
  assert.equal(gacha.publicSnapshot({stream:true}).topic,undefined);
  await gacha.setShowOnStream(true);
  assert.equal(gacha.publicSnapshot({stream:true}).topic.text,pending[0].text);
  assert.ok(!JSON.stringify(messages.map(({ws,...m})=>m)).includes('192.0.2.20'));
  assert.ok(!JSON.stringify(gacha.stored()).includes(pending[0].text));
});

test('使うまでファイルを作らず、保存・読み直しで続き、壊れていたら退避する',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-topic-'));
  try{
    const file=path.join(dir,'topic-gacha.json');
    const f=fixture();await f.gacha.initialize(file);f.gacha.setEnabled(true);assert.equal(fs.existsSync(file),false);
    await f.gacha.setAccepting(true);await f.gacha.setCategory('game',false);await f.gacha.setAvoidRepeats(false);await f.gacha.draw();
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    saved.custom=[{id:'caabbccaabbcc',text:'以前の自分の話題'}];
    fs.writeFileSync(file,JSON.stringify(saved));
    const g=fixture();g.setHost(false);await g.gacha.initialize(file);g.gacha.setEnabled(true);
    assert.equal(g.gacha.hostSnapshot().accepting,true);
    assert.equal(g.gacha.publicSnapshot().accepting,false);
    g.setHost(true);assert.equal(g.gacha.publicSnapshot().accepting,true);
    g.setHost(false);assert.equal(g.gacha.publicSnapshot().accepting,false);
    g.setHost(true);assert.equal(g.gacha.publicSnapshot().accepting,true);
    assert.equal(g.gacha.custom[0].text,'以前の自分の話題');assert.ok(!g.gacha.pool().some(t=>t.category==='custom'));assert.equal(g.gacha.avoidRepeats,false);assert.ok(g.gacha.off.has('game'));assert.equal(g.gacha.current.text,f.gacha.current.text);
    fs.writeFileSync(file,JSON.stringify({version:1,showOnStream:true,offCategories:[],custom:[],hidden:['nope:1'],recent:[],current:null}));
    const h=fixture();await h.gacha.initialize(file);assert.match(h.gacha.error,/退避/);assert.equal(h.gacha.showOnStream,false);
    assert.ok(fs.readdirSync(dir).some(n=>n.includes('.corrupt-')));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('IPC：操作は本体だけ、配信の画面は出すと決めたものだけ',async()=>{
  const handlers={},sent=[];let listener;const calls=[];
  const server={ready:Promise.resolve(),getTopicGacha:()=>({h:1}),getTopicGachaStream:()=>({s:1}),topicGachaAction:(...a)=>{calls.push(a);return 1;},onTopicGacha:cb=>{listener=cb;}};
  registerTopicGacha({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(['main',...v])}})},overlayManager:{sendToOverlay:(...v)=>sent.push(['overlay',...v])}});
  await assert.rejects(handlers['topic-gacha-action']({app:true},'draw'));await assert.rejects(handlers['topic-gacha-action']({app:true},'submissionIp','id'));await assert.rejects(handlers['topic-gacha-state']({app:true}));
  await assert.rejects(handlers['topic-gacha-action']({main:true},{}));
  await handlers['topic-gacha-action']({main:true},'category','food',false,'extra');assert.deepEqual(calls,[['category','food',false]]);
  assert.deepEqual(await handlers['topic-gacha-stream']({app:true}),{s:1});
  listener({host:{h:2},stream:{s:2}});listener({host:{h:3}});assert.deepEqual(sent,[['main','topic-gacha',{h:2}],['overlay','topic-gacha',{s:2}],['main','topic-gacha',{h:3}]]);
});

test('インジケーターにだけ投稿を送り、表示部には公開用の情報だけを送る', async () => {
  const handlers={},sent=[];
  let listener;
  const server={ready:Promise.resolve(),getTopicGacha:()=>({submissions:[{id:'id',text:'投稿'}]}),
    topicGachaAction:name=>name,onTopicGacha:callback=>{listener=callback;}};
  registerTopicGacha({
    ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:()=>false,isIndicator:event=>event.indicator,
    isAppSender:event=>event.app,getServer:()=>server,mainWindow:{getMainWindow:()=>null},
    overlayManager:{sendToIndicator:(...args)=>sent.push(['indicator',...args]),sendToOverlay:(...args)=>sent.push(['stream',...args])}
  });
  assert.equal((await handlers['topic-gacha-state']({indicator:true})).submissions.length,1);
  await assert.rejects(handlers['topic-gacha-state']({app:true}));
  assert.equal(await handlers['topic-gacha-action']({indicator:true},'submissionIp','id'),'submissionIp');
  await assert.rejects(handlers['topic-gacha-action']({indicator:true},'draw'));
  listener({host:{submissions:[{id:'id',text:'投稿'}]},stream:{enabled:false}});
  assert.deepEqual(sent,[['indicator','indicator-topics',{submissions:[{id:'id',text:'投稿'}]}],['stream','topic-gacha',{enabled:false}]]);
});

test('現在の話題を下ろす操作は表示部から、実際に配信表示中のときだけ使える', async () => {
  const handlers={}, actions=[];
  let enabled=false;
  registerTopicGacha({
    ipcMain:{handle:(channel,fn)=>{handlers[channel]=fn;}},
    isMain:()=>false, isDisplay:event=>event.display===true, isAppSender:()=>true,
    getServer:()=>({ready:Promise.resolve(),onTopicGacha:()=>{},getTopicGachaStream:()=>({enabled}),
      topicGachaAction:action=>{actions.push(action);}})
  });
  const dismiss=handlers['topic-gacha-dismiss'];
  await assert.rejects(dismiss({}));
  await dismiss({display:true});
  assert.deepEqual(actions,[]);
  enabled=true;
  await dismiss({display:true});
  assert.deepEqual(actions,['clear']);
});

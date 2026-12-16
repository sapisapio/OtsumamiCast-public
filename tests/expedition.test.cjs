// おつまみ遠征隊（お試し機能）：時間で進む・ホスト中だけ・レスの行動と上限・静かなほうが得にならない・保存・権限
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {Expedition,validData,xpNeed,levelStats,MAX_LEVEL,ACTIONS_PER_MINUTE}=require('../server/expedition');
const {registerExpedition}=require('../ipc/expedition-handlers');
const info={url:'https://bbs.jpnkn.com/test/read.cgi/sapio/77/'};

function fixture(opts={}){
  let host=true,time=0,n=0;const messages=[];
  const manager={clients:new Map(),hasHost:()=>host,sendTo:(ws,m)=>messages.push({ws,...m})};
  const ex=new Expedition(manager,{now:()=>time,random:()=>0.5,autoTick:false,...opts});
  const ws={readyState:1,bufferedAmount:0};manager.clients.set(ws,{role:'viewer'});
  return {ex,ws,messages,last:()=>messages.filter(m=>m.ws===ws).at(-1)?.state,host(v){host=v;},
    // 秒数だけ1秒ずつ時間を進める
    run(sec){for(let i=0;i<sec;i++){time+=1000;ex.tick();}},
    reply(count=1){ex.observe({info,responses:Array.from({length:count},()=>({number:++n,body:'ふつうのレス'}))});}};
}
const total=ex=>{let xp=ex.state.xp;for(let l=1;l<ex.state.level;l++)xp+=xpNeed(l);return xp;};
const mats=ex=>Object.values(ex.state.materials).reduce((a,b)=>a+b,0);

test('オフの間は進まず、リスナーにも配信の画面にも何も見せない',()=>{
  const f=fixture();f.ex.tick();f.run(120);f.reply(3);
  assert.equal(f.ex.state.wins,0);assert.equal(f.ex.publicSnapshot().enabled,false);
  f.ex.handle(f.ws,{action:'state'});assert.equal(f.last().enabled,false);
});

test('ホストを開始している間だけ時間で進み、止まっていた間はさかのぼらない',()=>{
  const f=fixture();f.ex.setEnabled(true);f.ex.tick();f.run(300);
  const wins=f.ex.state.wins;assert.ok(wins>=9,`勝ち ${wins}`);assert.ok(f.ex.state.xp>0||f.ex.state.level>1);
  f.host(false);f.run(3600);assert.equal(f.ex.state.wins,wins);assert.equal(f.ex.running,false);
  f.host(true);f.run(1);assert.equal(f.ex.state.wins,wins);// 再開の最初は出発だけ
  assert.ok(JSON.stringify(f.ex.publicSnapshot()).length<2048);
});

test('レベルは上限で止まり、上がるほど強く・速くなる',()=>{
  const f=fixture();f.ex.setEnabled(true);
  assert.ok(xpNeed(2)>xpNeed(1)&&xpNeed(49)<20000);
  f.ex.gainXp(1e9);assert.equal(f.ex.state.level,MAX_LEVEL);assert.equal(f.ex.state.xp,0);
  const g=fixture();assert.ok(f.ex.power()>g.ex.power());
  assert.ok(levelStats(50).interval<levelStats(1).interval&&levelStats(50).find>levelStats(1).find);
});

test('ぬしに勝てないときは手前に戻って素材を集め続け、止まらない',()=>{
  const f=fixture();f.ex.setEnabled(true);f.ex.state.area=8;f.ex.state.step=10;// レベル1では勝てない
  f.ex.tick();f.run(30);assert.equal(f.ex.state.area,8);assert.equal(f.ex.state.step,7);
  const before=mats(f.ex);f.run(600);assert.ok(mats(f.ex)>before);assert.equal(f.ex.state.area,8);
});

test('レスは中身を見ずに1件1回の行動。1分に3回までで、超えた分は応援だけ。オフやホスト外は何も起きない',()=>{
  const f=fixture();f.ex.setEnabled(true);f.ex.tick();
  f.reply(10);assert.equal(f.ex.state.actions,ACTIONS_PER_MINUTE);assert.equal(f.ex.state.cheer,10-ACTIONS_PER_MINUTE);
  f.run(61);f.reply(1);assert.equal(f.ex.state.actions,ACTIONS_PER_MINUTE+1);
  // 同じレスはもう数えない
  f.ex.observe({info,responses:[{number:1}]});assert.equal(f.ex.state.actions,ACTIONS_PER_MINUTE+1);
  f.host(false);f.ex.tick();f.reply(1);assert.equal(f.ex.state.actions,ACTIONS_PER_MINUTE+1);
  // 削除されたレスは行動にしない
  f.host(true);f.ex.tick();f.run(61);f.ex.observe({info,responses:[{number:999,deleted:true}]});assert.equal(f.ex.state.actions,ACTIONS_PER_MINUTE+1);
});

test('静かな間はためが増え（5分で満タン）、久しぶりのレスは大きな連携。でもレスが多いほうが少し多く手に入る',()=>{
  const quiet=fixture(),some=fixture(),busy=fixture(),none=fixture();
  for(const f of [quiet,some,busy,none]){f.ex.setEnabled(true);f.ex.tick();}
  // 10分間：ずっと静か／5分ごとに1レス／20秒ごとに1レス／レス無し
  for(let t=1;t<=600;t++){
    for(const f of [quiet,some,busy,none])f.run(1);
    if(t%300===0)quiet.reply(1);
    if(t%120===0)some.reply(1);
    if(t%20===0)busy.reply(1);
  }
  assert.equal(quiet.ex.state.actions,2);
  const score=f=>total(f.ex)+mats(f.ex);
  assert.ok(score(quiet)>score(none),'1レスでもちゃんと得をする');
  assert.ok(score(some)>=score(quiet),'2分ごとのほうが5分ごとより少なくない');
  assert.ok(score(busy)>=score(some),'レスが多いほうが少なくない');
  assert.ok(score(busy)<score(none)*2,'勢いのある配信だけが極端に得をしない');
});

test('使うまでファイルを作らず、保存・読み直しで続き、壊れていたら退避する',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-exp-'));
  try{
    const file=path.join(dir,'expedition.json');
    const f=fixture();await f.ex.initialize(file);f.ex.observe({info,responses:[{number:1}]},true);await f.ex.flush();assert.equal(fs.existsSync(file),false);
    f.ex.setEnabled(true);f.ex.tick();f.run(400);f.reply(2);await f.ex.flush();
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(validData(saved),true);
    const g=fixture();await g.ex.initialize(file);assert.deepEqual(g.ex.state,f.ex.state);
    // 前の配信で数えたレスは数え直さない
    g.ex.setEnabled(true);g.ex.tick();g.ex.observe({info,responses:[{number:1},{number:2}]});assert.equal(g.ex.state.actions,f.ex.state.actions);
    fs.writeFileSync(file,JSON.stringify({...saved,materials:{'へんな素材':1}}));
    const h=fixture();await h.ex.initialize(file);assert.match(h.ex.error,/退避/);assert.equal(h.ex.state.level,1);
    assert.ok(fs.readdirSync(dir).some(n=>n.includes('.corrupt-')));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('保存データの形を確かめる（装備の名前・数・素材の名前）',()=>{
  const f=fixture();const ok=f.ex.stored();assert.equal(validData(ok),true);
  for(const bad of [{level:0},{level:51},{xp:-1},{area:1000},{step:11},{equip:{weapon:{name:'x'.repeat(30),power:1},armor:null,charm:null}},{equip:{sword:null}},{materials:{__proto__:null,'どんぐり':-1}},{tracker:null}])
    assert.equal(validData({...ok,...bad}),false,JSON.stringify(bad));
});

test('リスナーは状態を見るだけ（1秒に1回）。IPC：本体と配信の画面だけ',async()=>{
  const f=fixture();f.ex.setEnabled(true);const before=f.messages.length;
  f.ex.handle(f.ws,{action:'reset'});f.ex.handle(f.ws,{action:'state'});f.ex.handle(f.ws,{action:'state'});assert.equal(f.messages.length,before+1);
  const handlers={},sent=[];let listener;
  const server={ready:Promise.resolve(),getExpedition:()=>({h:1}),getExpeditionStream:()=>({s:1}),onExpedition:cb=>{listener=cb;}};
  registerExpedition({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(['main',...v])}})},overlayManager:{sendToOverlay:(...v)=>sent.push(['overlay',...v])}});
  await assert.rejects(handlers['expedition-state']({app:true}));await assert.rejects(handlers['expedition-stream']({}));
  assert.deepEqual(await handlers['expedition-state']({main:true}),{h:1});assert.deepEqual(await handlers['expedition-stream']({app:true}),{s:1});
  listener({host:{h:2},stream:{s:2}});assert.deepEqual(sent,[['main','expedition',{h:2}],['overlay','expedition',{s:2}]]);
});

test('主人公の見た目は Vcast の保存済み画像だけ（ほかの場所や形は使わない）',()=>{
  const pick=image=>{const f=fixture({heroImage:()=>image});f.ex.setEnabled(true);return f.ex.publicSnapshot().hero;};
  assert.equal(pick('/images/vcast-avatar.png?v=1794799507516'),'/images/vcast-avatar.png?v=1794799507516');
  assert.equal(pick('/images/vcast-avatar.png'),'/images/vcast-avatar.png');
  for(const bad of ['','data:image/png;base64,AAAA','https://example.com/a.png','/images/../secret.png','/images/a.png?x=1','javascript:alert(1)',null,42])assert.equal(pick(bad),'');
});

test('仲間：進んだ地域で増え、配信の前後だけ入れ替えられ、効き目が出る',async()=>{
  const f=fixture();f.ex.setEnabled(true);
  assert.deepEqual(f.ex.state.party,['kenshi','kusushi']);
  await assert.rejects(f.ex.setMember(0,'kakeashi'),/まだ/);
  f.ex.state.best=2;const slow=f.ex.interval();await f.ex.setMember(0,'kakeashi');assert.ok(f.ex.interval()<slow);
  await f.ex.setMember(1,'kakeashi');assert.deepEqual(f.ex.state.party,['kusushi','kakeashi']);// 同じ人は2人にならず入れ替わる
  await f.ex.setMember(0,null);assert.deepEqual(f.ex.state.party,[null,'kakeashi']);
  for(const [slot,id] of [[2,'kenshi'],[-1,'kenshi'],['0','kenshi'],[0,'__proto__'],[0,'nobody']])await assert.rejects(f.ex.setMember(slot,id));
  f.ex.tick();assert.equal(f.ex.running,true);await assert.rejects(f.ex.setMember(0,'kenshi'),/ホストを開始する前/);
  f.ex.setEnabled(false);await assert.rejects(f.ex.setShowLog(false),/あそび/);
});

test('記録：レベル・装備・ぬし・連携だけを残し（30件まで）、配信の画面に出すかを選べる。図鑑に載る',async()=>{
  const f=fixture();f.ex.setEnabled(true);f.ex.tick();f.run(3600);
  const kinds=new Set(f.ex.state.log.map(e=>e.kind));assert.ok(kinds.has('start')&&kinds.has('level')&&kinds.has('boss'),[...kinds].join());
  assert.ok(!kinds.has('win')&&!kinds.has('cheer'));assert.ok(f.ex.state.log.length<=30);
  assert.equal(f.ex.publicSnapshot().log.length,3);await f.ex.setShowLog(false);assert.equal(f.ex.publicSnapshot().log.length,0);
  const dex=f.ex.hostSnapshot().dex;assert.equal(dex.length,10);assert.ok(dex[0].material&&dex[0].enemies.some(Boolean));assert.ok(dex[0].enemies[2].includes('ぬし'));
  assert.ok(dex[9].enemies.every(e=>e===''));// まだ行っていない所は「？」のまま
});

test('0.2.36 の保存（仲間・記録・図鑑が無い）もそのまま読める。おかしな仲間・記録・図鑑は退避',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-exp2-'));
  try{
    const file=path.join(dir,'expedition.json');const old={...fixture().ex.stored()};for(const k of ['party','showLog','log','dex'])delete old[k];
    old.level=7;fs.writeFileSync(file,JSON.stringify(old));
    const f=fixture();await f.ex.initialize(file);assert.equal(f.ex.state.level,7);assert.deepEqual(f.ex.state.party,['kenshi','kusushi']);assert.equal(f.ex.error,'');
    const ok=f.ex.stored();
    for(const bad of [{party:['kenshi']},{party:['kenshi','kenshi']},{party:['x',null]},{showLog:'yes'},{log:[{text:'a\nb',kind:'level',at:1}]},{log:[{text:'a',kind:'win',at:1}]},{log:Array(31).fill({text:'a',kind:'level',at:1})},{dex:{enemies:['99:0'],gear:{},materials:[]}},{dex:{enemies:[],gear:{'0:weapon':-1},materials:[]}},{dex:{enemies:['0:0','0:0'],gear:{},materials:[]}}])
      assert.equal(validData({...ok,...bad}),false,JSON.stringify(bad).slice(0,80));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('IPC：仲間の入れ替えなどの操作は本体だけ',async()=>{
  const handlers={},calls=[];
  const server={ready:Promise.resolve(),expeditionAction:(...a)=>{calls.push(a);return 1;},onExpedition(){}};
  registerExpedition({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>null},overlayManager:{sendToOverlay(){}}});
  await assert.rejects(handlers['expedition-action']({app:true},'member',0,'kenshi'));await assert.rejects(handlers['expedition-action']({main:true},{}));
  await handlers['expedition-action']({main:true},'member',0,'kenshi','extra');assert.deepEqual(calls,[['member',0,'kenshi']]);
});

test('何も起きないまま出発をくり返しても、出発の記録は1つ',()=>{
  const f=fixture();f.ex.setEnabled(true);
  for(let i=0;i<3;i++){f.ex.tick();f.host(false);f.ex.tick();f.host(true);}
  assert.deepEqual(f.ex.state.log.map(e=>e.kind),['start']);
});

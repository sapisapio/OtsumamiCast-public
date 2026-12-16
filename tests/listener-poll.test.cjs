// アンケート（お試し機能）：出す・投票・選び直し・締め切り・保存・権限
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {ListenerPoll,LIMITS,cleanDraft}=require('../server/listener-poll');
const {TrialFeatures}=require('../server/trial-features');
const {registerListenerPoll}=require('../ipc/listener-poll-handlers');

function fixture({time=1_000_000}={}){
  const messages=[];let now=time;
  const manager={clients:new Map(),sendTo:(ws,m)=>messages.push({ws,...m}),getClientIp:ws=>ws.ip};
  const poll=new ListenerPoll(manager,{now:()=>now});
  const viewer=ip=>{const ws={readyState:1,bufferedAmount:0,ip};manager.clients.set(ws,{role:'viewer'});return ws;};
  return {poll,manager,messages,viewer,advance(ms){now+=ms;},now:()=>now,last:ws=>messages.filter(m=>m.ws===ws).at(-1)?.state};
}
const draft={question:'次の配信内容は？',options:['1','2','3','4']};

test('オフの間はアンケートを出せず、リスナーにも何も見せない',async()=>{
  const f=fixture();const ws=f.viewer('192.0.2.1');
  await assert.rejects(f.poll.start(draft),/投票の受付/);
  f.poll.handle(ws,{action:'state'});assert.deepEqual(Object.keys(f.last(ws)),['enabled','revision']);assert.equal(f.last(ws).enabled,false);
  f.poll.setEnabled(true);await f.poll.start(draft);f.poll.setEnabled(false);
  f.advance(2000);f.poll.handle(ws,{action:'vote',pollId:f.poll.current.id,option:0});assert.equal(f.poll.votes.size,0);
  assert.equal(f.poll.publicSnapshot().enabled,false);assert.equal(f.poll.publicSnapshot({stream:true}).enabled,false);
});

test('同じIPの最初の1票だけを数える。生の IP は残さない',async()=>{
  const f=fixture();f.poll.setEnabled(true);await f.poll.start(draft);const id=f.poll.current.id;
  const a=f.viewer('192.0.2.1'),a2=f.viewer('192.0.2.1'),b=f.viewer('198.51.100.7');
  f.poll.handle(a,{action:'vote',pollId:id,option:1});f.poll.handle(b,{action:'vote',pollId:id,option:1});
  f.poll.handle(a2,{action:'vote',pollId:id,option:2});// 同じ回線の別の窓からの票も無効
  assert.equal(f.poll.votes.size,2);assert.deepEqual(f.poll.counts(),[0,2,0,0]);
  f.advance(1000);f.poll.handle(a,{action:'vote',pollId:id,option:3});assert.deepEqual(f.poll.counts(),[0,2,0,0]);
  assert.equal(f.last(a).poll.myVote,1);
  const stored=JSON.stringify(f.poll.stored());assert.ok(!stored.includes('192.0.2.1'));assert.ok(!stored.includes('198.51.100.7'));
  assert.ok(!JSON.stringify(f.poll.hostSnapshot()).includes('192.0.2'));
});

test('不正な票・違うアンケート・連打・配信者やまだ参加していない接続の票は数えない',async()=>{
  const f=fixture();f.poll.setEnabled(true);await f.poll.start(draft);const id=f.poll.current.id;const ws=f.viewer('192.0.2.1');
  for(const option of [-1,4,1.5,'1',null,NaN])f.poll.handle(ws,{action:'vote',pollId:id,option}),f.advance(1000);
  f.poll.handle(ws,{action:'vote',pollId:'0000000000000000',option:0});f.advance(1000);
  assert.equal(f.poll.votes.size,0);
  f.poll.handle(ws,{action:'vote',pollId:id,option:0});f.poll.handle(ws,{action:'vote',pollId:id,option:1});// 1秒以内の2票目は捨てる
  assert.deepEqual(f.poll.counts(),[1,0,0,0]);
  const host={readyState:1,bufferedAmount:0,ip:'192.0.2.9'};f.manager.clients.set(host,{role:'host'});f.poll.handle(host,{action:'vote',pollId:id,option:2});
  const stranger={readyState:1,bufferedAmount:0,ip:'192.0.2.10'};f.poll.handle(stranger,{action:'vote',pollId:id,option:2});
  assert.equal(f.poll.votes.size,1);
});

test('結果を隠す設定では締め切るまで数を渡さず、配信の画面には出すと決めたときだけ渡す',async()=>{
  const f=fixture();f.poll.setEnabled(true);await f.poll.start({...draft,showResults:'closed',showOnStream:false});
  const ws=f.viewer('192.0.2.1');f.poll.handle(ws,{action:'vote',pollId:f.poll.current.id,option:0});
  assert.equal(f.last(ws).poll.counts,null);assert.equal(f.last(ws).poll.total,null);assert.equal(f.last(ws).poll.myVote,0);
  assert.equal(f.poll.publicSnapshot({stream:true}).enabled,false);
  await f.poll.close();assert.deepEqual(f.poll.publicSnapshot().poll.counts,[1,0,0,0]);
  await f.poll.clearCurrent();await f.poll.start({...draft,showOnStream:true,showStreamResults:false});
  assert.equal(f.poll.publicSnapshot({stream:true}).enabled,true);
  assert.equal(f.poll.publicSnapshot({stream:true}).poll.counts,null);
  assert.deepEqual(f.poll.publicSnapshot().poll.counts,[0,0,0,0]);
  await f.poll.setStreamResults(true);
  assert.deepEqual(f.poll.publicSnapshot({stream:true}).poll.counts,[0,0,0,0]);
});

test('締め切りの日時を過ぎると自動で締め、票を受け付けない',async()=>{
  const f=fixture();f.poll.setEnabled(true);await f.poll.start({...draft,closesAt:f.now()+60_000});const id=f.poll.current.id;const ws=f.viewer('192.0.2.1');
  f.advance(61_000);f.poll.handle(ws,{action:'vote',pollId:id,option:0});
  assert.equal(f.poll.votes.size,0);assert.equal(f.poll.isOpen(),false);
  await assert.rejects(f.poll.start({...draft,closesAt:f.now()-1}),/今より後/);
  await f.poll.start({...draft,closesAt:f.now()+365*86400000});
  assert.equal(f.poll.isOpen(),true);f.poll.shutdown();
});

test('同時に開けるのは1つ。締めたものは過去の結果へ移り、件数に上限がある',async()=>{
  const f=fixture();f.poll.setEnabled(true);await f.poll.start(draft);
  await assert.rejects(f.poll.start(draft),/締め切って/);
  for(let i=0;i<LIMITS.history+5;i++){await f.poll.close();await f.poll.start({question:'Q'+i,options:['a','b']});}
  assert.equal(f.poll.history.length,LIMITS.history);assert.equal(f.poll.history[0].question,'Q'+(LIMITS.history+3));
  const target=f.poll.history[1].id;await f.poll.deleteHistory(target);assert.ok(!f.poll.history.some(h=>h.id===target));
});

test('質問・選択肢の長さと数を確かめる',()=>{
  const now=1;
  for(const bad of [null,{question:'',options:['a','b']},{question:'x'.repeat(101),options:['a','b']},{question:'q',options:['a']},{question:'q',options:Array.from({length:9},(_,i)=>String(i))},{question:'q',options:['a','a']},{question:'q',options:['a','x'.repeat(41)]},{question:'q\u0000',options:['a','b']},{question:'q',options:'ab'}])assert.throws(()=>cleanDraft(bad,now));
  const ok=cleanDraft({question:' 次は？ ',options:['  1 ','','2'],showResults:'weird',showOnStream:'yes'},now);
  assert.deepEqual(ok,{question:'次は？',options:['1','2'],closesAt:null,showOnStream:false,showResults:'always'});
});

test('使うまでファイルを作らず、保存・読み直しで票と過去の結果が続き、壊れていたら退避する',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-poll-'));
  try{
    const file=path.join(dir,'listener-poll.json');
    const f=fixture();await f.poll.initialize(file);f.poll.setEnabled(true);assert.equal(fs.existsSync(file),false);
    await f.poll.start(draft);const ws=f.viewer('192.0.2.1');f.poll.handle(ws,{action:'vote',pollId:f.poll.current.id,option:2});await f.poll.save();
    const raw=fs.readFileSync(file,'utf8');assert.ok(!raw.includes('192.0.2.1'));
    const g=fixture();await g.poll.initialize(file);g.poll.setEnabled(true);
    assert.equal(g.poll.current.question,draft.question);assert.deepEqual(g.poll.counts(),[0,0,1,0]);
    const ws2=g.viewer('192.0.2.1');g.poll.handle(ws2,{action:'vote',pollId:g.poll.current.id,option:0});assert.equal(g.poll.votes.size,1);assert.deepEqual(g.poll.counts(),[0,0,1,0]);// 再起動後も最初の票を維持
    fs.writeFileSync(file,'{"version":1,"secret":"bad"}');
    const h=fixture();await h.poll.initialize(file);assert.equal(h.poll.current,null);assert.match(h.poll.error,/退避/);
    assert.ok(fs.readdirSync(dir).some(n=>n.includes('.corrupt-')));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('お試し機能は初期オフで、オンにするまでファイルを作らず、知らない名前は断る',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-trial-'));
  try{
    const file=path.join(dir,'trial-features.json');const t=new TrialFeatures({shelved:[]});await t.initialize(file);
    assert.deepEqual(t.list(),[{id:'poll',name:'アンケート',enabled:false},{id:'expedition',name:'おつまみ遠征隊',enabled:false},{id:'notice',name:'休憩・お知らせ',enabled:false}]);assert.equal(fs.existsSync(file),false);
    const seen=[];t.onChange((id,v)=>seen.push([id,v]));
    await assert.rejects(t.set('__proto__',true));await assert.rejects(t.set('poll','yes'));
    await t.set('poll',true);assert.deepEqual(seen,[['poll',true]]);
    const u=new TrialFeatures({shelved:[]});await u.initialize(file);assert.equal(u.isEnabled('poll'),true);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('IPC：操作は本体だけ、配信の画面は出すと決めたものだけを受け取る',async()=>{
  const handlers={},sent=[];let listener;const server={ready:Promise.resolve(),getTrialFeatures:()=>[],setTrialFeature:()=>[],getListenerPoll:()=>({host:true}),getListenerPollStream:()=>({stream:true}),startListenerPoll:x=>x,closeListenerPoll:()=>1,clearListenerPoll:()=>1,deleteListenerPollHistory:()=>1,onListenerPoll:cb=>{listener=cb;}};
  registerListenerPoll({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(['main',...v])}})},overlayManager:{sendToOverlay:(...v)=>sent.push(['overlay',...v])}});
  for(const k of ['trial-feature-set','listener-poll-start','listener-poll-close','listener-poll-state'])await assert.rejects(handlers[k]({app:true}));
  assert.deepEqual(await handlers['listener-poll-stream']({app:true}),{stream:true});await assert.rejects(handlers['listener-poll-stream']({}));
  listener({host:{h:1},stream:{s:1}});assert.deepEqual(sent,[['main','listener-poll',{h:1}],['overlay','listener-poll',{s:1}]]);
});

test('見送り中のお試し機能は、保存でオンでも止まったままで、設定にも並ばない',async()=>{
  const t=new TrialFeatures({read:async()=>({found:true,data:{poll:true,topics:true,expedition:true,notice:true}}),write:async()=>{}});
  await t.initialize('x');
  assert.equal(t.isEnabled('poll'),false);assert.equal(t.isEnabled('expedition'),false);assert.equal(t.isEnabled('notice'),false);
  assert.equal(t.legacyTopicsEnabled,true);
  assert.deepEqual(t.list(),[]);
  await assert.rejects(()=>t.set('expedition',true));
  await assert.rejects(()=>t.set('topics',true));
  await assert.rejects(()=>t.set('poll',true));
});

const test=require('node:test'),assert=require('node:assert/strict');
const {ReplyLottery,ReplyTracker}=require('../server/reply-lottery');
const {registerReplyLottery}=require('../ipc/reply-lottery-handlers');
const info={url:'https://bbs.jpnkn.com/test/read.cgi/sapio/77/'};
const res=number=>({number,body:'テスト'});
function fixture(){let host=true,value=0,time=1000,calls=0;const messages=[];const manager={clients:new Map(),hasHost:()=>host,sendTo:(ws,message)=>messages.push({ws,...message})};
 const lottery=new ReplyLottery(manager,{random:()=>{calls++;return value;},now:()=>time});const ws={readyState:1,bufferedAmount:0};manager.clients.set(ws,{role:'viewer'});
 return {lottery,manager,messages,ws,number:n=>value=n,calls:()=>calls,advance(){time+=1000;},host(v){host=v;lottery.refresh();},observe(numbers,baseline=false,source=info){lottery.observe({info:source,responses:numbers.map(res),baseline});}};
}
test('初期読み込みは抽選せず、以後の新着だけ1回ずつ抽選する',()=>{
 const f=fixture();f.lottery.setAllowed(true);f.observe([1,2,3],true);assert.equal(f.lottery.total,0);f.observe([3,4,5]);assert.equal(f.lottery.total,2);f.observe([1,2,3,4,5]);assert.equal(f.lottery.total,2);assert.equal(f.calls(),2);
});
test('HTTPの全件再取得・番号の巻き戻り・開き直しでも過去を再抽選しない',()=>{
 const f=fixture();f.lottery.setAllowed(true);f.observe([1,2],true);f.observe([3,4]);f.observe([1,2,3]);f.observe([1,2,3,4,5],true);f.observe([4,5,6]);assert.equal(f.lottery.total,3);assert.equal(f.lottery.recent.at(-1).number,6);
});
test('板全体の仮番号でなく元スレと元のレス番号で判定し、順番が前後しても処理する',()=>{
 const tracker=new ReplyTracker(),feed={feed:true,url:'https://bbs.jpnkn.com/sapio/'};
 const source=(thread,n,ordinal)=>({number:ordinal,sourceNumber:n,sourceUrl:`https://bbs.jpnkn.com/test/read.cgi/sapio/${thread}/`});
 assert.equal(tracker.accept(feed,source(77,9,1)),true);assert.equal(tracker.accept(feed,source(77,8,2)),true);assert.equal(tracker.accept(feed,source(77,9,999)),false);assert.equal(tracker.accept(feed,source(88,9,3)),true);
 assert.equal(tracker.accept(info,res(9)),false);assert.equal(tracker.accept({url:'http://bbs.jpnkn.com/test/read.cgi/sapio/77/l50'},res(8)),false);
});
test('停止中とホスト開始前のレスは記録だけし、有効化や再開で後から抽選しない',()=>{
 const f=fixture();f.observe([1]);f.lottery.setAllowed(true);f.observe([1,2]);assert.equal(f.lottery.total,1);f.lottery.setAllowed(false);f.observe([3]);f.lottery.setAllowed(true);f.observe([3,4]);assert.equal(f.lottery.total,1);
 f.host(false);assert.equal(f.lottery.allowed,false);assert.equal(f.lottery.total,0);f.lottery.setAllowed(true);f.observe([5]);assert.equal(f.calls(),2);f.host(true);f.observe([5,6]);assert.equal(f.lottery.total,1);assert.equal(f.calls(),3);
});
test('白50・青25・黄12・緑8・赤4・虹1の境目を守り、同じ抽選結果を全画面へ知らせる',()=>{
 const f=fixture();f.lottery.setAllowed(true);let n=1;
 for(const [value,color] of [[0,'white'],[49,'white'],[50,'blue'],[74,'blue'],[75,'yellow'],[86,'yellow'],[87,'green'],[94,'green'],[95,'red'],[98,'red'],[99,'rainbow']]){f.number(value);f.observe([n++]);assert.equal(f.lottery.recent.at(-1).color,color);}
 assert.deepEqual(f.lottery.counts,{white:2,blue:2,yellow:2,green:2,red:2,rainbow:1});assert.equal(f.messages.at(-1).event.results.at(-1).color,'rainbow');
});
test('確率の重みを変えると合計の範囲で抽選し、0の色は出ない',async()=>{
 let max=0;const manager={clients:new Map(),hasHost:()=>true,sendTo(){}};
 const lottery=new ReplyLottery(manager,{random:m=>{max=m;return m-1;}});lottery.setAllowed(true);
 await lottery.setWeights({white:0,blue:0,yellow:0,green:0,red:3,rainbow:0});lottery.observe({info,responses:[res(1)]});
 assert.equal(max,3);assert.equal(lottery.recent.at(-1).color,'red');
 await lottery.setWeights({white:5,blue:0,yellow:0,green:0,red:0,rainbow:7});lottery.observe({info,responses:[res(2)]});assert.equal(max,12);assert.equal(lottery.recent.at(-1).color,'rainbow');
});
test('不正な重みは保存せず、前の値のまま',async()=>{
 const {cleanWeights,DEFAULT_WEIGHTS}=require('../server/reply-lottery');
 const lottery=new ReplyLottery({clients:new Map(),hasHost:()=>true,sendTo(){}});
 for(const bad of [null,[],'x',{},{...DEFAULT_WEIGHTS,white:-1},{...DEFAULT_WEIGHTS,white:1.5},{...DEFAULT_WEIGHTS,white:'5'},{...DEFAULT_WEIGHTS,white:10001},{white:0,blue:0,yellow:0,green:0,red:0,rainbow:0},{...DEFAULT_WEIGHTS,gold:5,rainbow:undefined}]){
  assert.equal(cleanWeights(bad),null);await assert.rejects(lottery.setWeights(bad));
 }
 assert.deepEqual(lottery.getWeights(),DEFAULT_WEIGHTS);
 // 余計な名前は捨てる
 assert.deepEqual(cleanWeights({...DEFAULT_WEIGHTS,__proto__:{x:1},gold:9}),DEFAULT_WEIGHTS);
});
test('確率は変えるまでファイルを作らず、保存・読み直し・壊れたときの退避ができる',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-lottery-'));
 try{
  const file=path.join(dir,'reply-lottery-config.json'),manager={clients:new Map(),hasHost:()=>true,sendTo(){}};
  const a=new ReplyLottery(manager);await a.initialize(file);assert.equal(fs.existsSync(file),false);
  const weights={white:1,blue:2,yellow:3,green:4,red:5,rainbow:6};await a.setWeights(weights);
  const b=new ReplyLottery(manager);await b.initialize(file);assert.deepEqual(b.getWeights(),weights);
  fs.writeFileSync(file,'{broken');const c=new ReplyLottery(manager);await c.initialize(file);
  assert.equal(c.getWeights().white,50);assert.ok(fs.readdirSync(dir).some(name=>name.includes('.corrupt-')));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('大量レスでも全件抽選し、履歴12件・通知24件だけを持つ',()=>{
 const f=fixture();f.lottery.setAllowed(true);f.observe(Array.from({length:10000},(_,n)=>n+1));assert.equal(f.calls(),10000);assert.equal(f.lottery.total,10000);assert.equal(f.lottery.recent.length,12);const event=f.messages.at(-1).event;assert.equal(event.results.length,24);assert.equal(event.omitted,9976);assert.equal(event.results.at(-1).number,10000);
});
test('重複判定は区間で保持し、古い番号を捨てて再抽選することなく容量を制限する',()=>{
 const tracker=new ReplyTracker();for(let n=1;n<100000;n++)assert.equal(tracker.accept(info,res(n)),true);assert.equal(tracker.threads.values().next().value.ranges.length,1);assert.equal(tracker.accept(info,res(1)),false);
 const second={url:'https://bbs.jpnkn.com/test/read.cgi/sapio/88/'};for(let n=2;n<1000;n+=2)tracker.accept(second,res(n));assert.ok(tracker.threads.get('bbs.jpnkn.com/test/read.cgi/sapio/88/').ranges.length<=128);assert.equal(tracker.accept(second,res(2)),false);
 for(let n=100;n<700;n++)tracker.accept({url:`https://bbs.jpnkn.com/test/read.cgi/sapio/${n}/`},res(1));assert.equal(tracker.threads.size,512);assert.equal(tracker.limited,true);assert.equal(tracker.accept(info,res(1)),false);
});
test('不正なレスや元スレ情報は抽選せず、状態に本文や元URLを含めない',()=>{
 const f=fixture();f.lottery.setAllowed(true);for(const number of [0,-1,1.2,NaN,Infinity,'1',1000000001])f.lottery.observe({info,responses:[res(number)]});
 f.observe([1],false,{url:'file:///secret'});f.observe([1],false,{feed:true,url:info.url});assert.equal(f.calls(),0);f.observe([1]);const state=JSON.stringify(f.lottery.snapshot());assert.ok(!state.includes('テスト'));assert.ok(!state.includes('jpnkn'));assert.equal(f.calls(),1);
});
test('公開リスナーは状態取得だけで、抽選・当選色・許可を指定できない',()=>{
 const f=fixture();f.lottery.handle(f.ws,{action:'allow',allowed:true});assert.equal(f.lottery.allowed,false);f.lottery.setAllowed(true);f.lottery.handle(f.ws,{action:'draw',color:'rainbow',number:999});assert.equal(f.lottery.total,0);
 f.messages.length=0;f.lottery.handle(f.ws,{action:'state'});f.lottery.handle(f.ws,{action:'state'});assert.equal(f.messages.length,1);f.advance();f.ws.bufferedAmount=200000;f.lottery.handle(f.ws,{action:'state'});assert.equal(f.messages.length,1);
});
test('管理IPCは本体だけで、状態と結果は表示窓へ中継し購読を重ねない',async()=>{
 const handlers={},sent=[];let listener,subs=0;const server={ready:Promise.resolve(),getReplyLottery:()=>({allowed:false}),allowReplyLottery:value=>({allowed:value}),onReplyLottery:cb=>{listener=cb;subs++;}};
 registerReplyLottery({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(v)}})},overlayManager:{sendToOverlay:(...v)=>sent.push(v)}});
 await assert.rejects(handlers['reply-lottery-allow']({app:true},true));await assert.rejects(handlers['reply-lottery-set-weights']({app:true},{}));await assert.rejects(handlers['reply-lottery-weights']({app:true}));await assert.rejects(handlers['reply-lottery-state']({}));await handlers['reply-lottery-state']({app:true});await handlers['reply-lottery-state']({app:true});assert.equal(subs,1);assert.equal((await handlers['reply-lottery-allow']({main:true},true)).allowed,true);listener({kind:'batch'});assert.equal(sent.length,2);
});
test('実際のFeedSessionでFastとHTTPの重複・切断復帰・再オープンを二重抽選しない',async()=>{
 const {FeedSession}=require('../bbs/feed-session'),{EventEmitter}=require('events');let content='a<><>d<>old<>T\n',fast;
 const f=fixture();f.lottery.setAllowed(true);
 const fetch=async(url,{headers={}}={})=>{const full=Buffer.from(content);const body=headers.Range?full.subarray(Number(/bytes=(\d+)/.exec(headers.Range)[1])):full;return {ok:true,status:headers.Range?206:200,headers:new Map(),arrayBuffer:async()=>body.buffer.slice(body.byteOffset,body.byteOffset+body.length)};};
 const session=new FeedSession({fetch,createFast:()=>{fast=new EventEmitter();fast.start=()=>{};fast.stop=()=>{};return fast;},send:(channel,payload)=>{if(channel==='bbs-push')f.lottery.observe(payload);}});
 const opened=await session.openThread(info.url,{live:true,useFast:true});f.lottery.observe({...opened,baseline:true});
 const message=n=>({board:'sapio',thread:'77',res:res(n)});fast.emit('message',message(2));assert.equal(f.lottery.total,1);content+='b<><>d<>new<>\n';f.lottery.observe(await session.update());assert.equal(f.lottery.total,1);
 fast.emit('message',message(2));fast.emit('message',message(3));content+='c<><>d<>next<>\n';f.lottery.observe(await session.update());assert.equal(f.lottery.total,2);
 f.lottery.observe({...await session.openThread(info.url,{live:true,useFast:true}),baseline:true});fast.emit('message',message(3));assert.equal(f.lottery.total,2);session.close();
});

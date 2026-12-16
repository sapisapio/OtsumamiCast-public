const test=require('node:test'),assert=require('node:assert/strict');
const {ReplySlot,judge}=require('../server/reply-slot'),{ReplyLottery}=require('../server/reply-lottery');
const {registerReplySlot}=require('../ipc/reply-slot-handlers');
const info={url:'https://bbs.jpnkn.com/test/read.cgi/sapio/77/'};
function fixture(){let host=true,calls=0,time=1000,next=[];const messages=[],manager={clients:new Map(),hasHost:()=>host,sendTo:(ws,message)=>messages.push({ws,...message})};
 const slot=new ReplySlot(manager,{random:()=>{calls++;return next.length?next.shift():0;},now:()=>time});const ws={readyState:1,bufferedAmount:0};manager.clients.set(ws,{role:'viewer'});
 return {slot,manager,ws,messages,calls:()=>calls,values:a=>next=a,advance(){time+=1000;},host(v){host=v;slot.refresh();},observe(numbers,baseline=false,source=info){slot.observe({info:source,responses:numbers.map(number=>({number,body:'模擬レス'})),baseline});}};
}
test('3リールの判定は全5種類に対応し、3つぞろいとペアを区別する',()=>{
 for(let n=0;n<5;n++)assert.equal(judge([n,n,n]),'triple');for(const row of [[1,1,2],[1,2,1],[2,1,1]])assert.equal(judge(row),'pair');assert.equal(judge([0,1,2]),'none');
 const f=fixture();f.slot.setAllowed(true);f.values([4,4,4,0,1,0,0,1,2]);f.observe([1,2,3]);assert.equal(f.calls(),9);assert.equal(f.slot.triples,1);assert.equal(f.slot.pairs,1);assert.deepEqual(f.slot.recent[0].symbols,[4,4,4]);assert.equal(f.slot.recent[2].match,'none');
});
test('初回・再取得・Fast/HTTP重複・板全体との切替は1レス1回転を保つ',()=>{
 const f=fixture();f.slot.setAllowed(true);f.observe([1,2],true);f.observe([2,3]);f.observe([1,2,3]);assert.equal(f.slot.total,1);
 const feed={feed:true,url:'https://bbs.jpnkn.com/sapio/'};f.slot.observe({info:feed,responses:[{number:1,sourceUrl:info.url,sourceNumber:3},{number:2,sourceUrl:info.url,sourceNumber:4}]});assert.equal(f.slot.total,2);f.observe([1,2,3,4],true);f.observe([4,5]);assert.equal(f.slot.total,3);assert.equal(f.calls(),9);
});
test('スロットとガラガラは同時に使え、それぞれの停止で相手を止めない',()=>{
 const f=fixture(),lottery=new ReplyLottery(f.manager,{random:()=>99});f.slot.setAllowed(true);lottery.setAllowed(true);
 const batch=n=>({info,responses:[{number:n}]});for(const n of [1,2]){f.slot.observe(batch(n));lottery.observe(batch(n));}assert.equal(f.slot.total,2);assert.equal(lottery.total,2);
 f.slot.setAllowed(false);f.slot.observe(batch(3));lottery.observe(batch(3));assert.equal(lottery.total,3);f.slot.setAllowed(true);f.slot.observe(batch(3));assert.equal(f.slot.total,0);f.slot.observe(batch(4));assert.equal(f.slot.total,1);assert.equal(lottery.total,3);
});
test('停止・ホスト前は記録だけを行い、ホスト終了で許可と結果を解除する',()=>{
 const f=fixture();f.observe([1]);f.slot.setAllowed(true);f.observe([1,2]);assert.equal(f.slot.total,1);f.host(false);assert.equal(f.slot.allowed,false);assert.equal(f.slot.total,0);assert.equal(f.slot.recent.length,0);
 f.slot.setAllowed(true);f.observe([3]);f.host(true);f.observe([3,4]);assert.equal(f.slot.total,1);assert.equal(f.calls(),6);assert.throws(()=>f.slot.setAllowed('true'));
});
test('1万レスも全件抽選し、履歴8件・通知16件と省略数を保つ',()=>{
 const f=fixture();f.slot.setAllowed(true);f.observe(Array.from({length:10000},(_,i)=>i+1));assert.equal(f.slot.total,10000);assert.equal(f.calls(),30000);assert.equal(f.slot.recent.length,8);const event=f.messages.at(-1).event;assert.equal(event.results.length,16);assert.equal(event.omitted,9984);assert.equal(event.results.at(-1).number,10000);
 assert.ok(!JSON.stringify(f.slot.snapshot()).includes('jpnkn'));assert.ok(!JSON.stringify(f.slot.snapshot()).includes('模擬レス'));
});
test('公開側の任意回転・当選指定・停止を拒否し、状態要求と遅い接続を制限する',()=>{
 const f=fixture();f.slot.handle(f.ws,{action:'allow',allowed:true});assert.equal(f.slot.allowed,false);f.slot.setAllowed(true);for(const action of ['spin','stop','result'])f.slot.handle(f.ws,{action,symbols:[4,4,4],number:999});assert.equal(f.slot.total,0);
 f.messages.length=0;f.slot.handle(f.ws,{action:'state'});f.slot.handle(f.ws,{action:'state'});assert.equal(f.messages.length,1);f.advance();f.ws.bufferedAmount=200000;f.slot.handle(f.ws,{action:'state'});assert.equal(f.messages.length,1);
});
test('スロット許可のIPCは本体だけで、表示窓は読むだけ・購読も重複しない',async()=>{
 const handlers={},sent=[];let listener,subs=0;const server={ready:Promise.resolve(),getReplySlot:()=>({allowed:false}),allowReplySlot:v=>({allowed:v}),onReplySlot:cb=>{listener=cb;subs++;}};
 registerReplySlot({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(v)}})},overlayManager:{sendToOverlay:(...v)=>sent.push(v)}});
 await assert.rejects(handlers['reply-slot-allow']({app:true},true));await assert.rejects(handlers['reply-slot-state']({}));await handlers['reply-slot-state']({app:true});await handlers['reply-slot-state']({app:true});assert.equal(subs,1);assert.equal((await handlers['reply-slot-allow']({main:true},true)).allowed,true);listener({kind:'batch'});assert.equal(sent.length,2);
});
function viewFixture(kind='slot'){
 const fs=require('fs'),vm=require('vm');let time=0,id=0;const timers=new Map();
 function node(){return {style:{},textContent:'',hidden:false,children:[],classList:{add(){},remove(){},toggle(){}},replaceChildren(){this.children=[];},append(n){this.children.push(n);}};}
 const reels=[node(),node(),node()],elements=Object.fromEntries(['.slot-result','.slot-total','.slot-recent','.lottery-result','.lottery-total','.lottery-recent','.lottery-ball'].map(k=>[k,node()])),container={...node(),querySelector:k=>elements[k],querySelectorAll:()=>reels};
 const context={document:{createElement:node},setTimeout:(fn,ms)=>{timers.set(++id,{fn,due:time+ms});return id;},clearTimeout:i=>timers.delete(i)};vm.runInNewContext(fs.readFileSync(require.resolve('../public/js/reply-'+kind+'-view.js'),'utf8'),context);const view=context[kind==='slot'?'ReplySlotView':'ReplyLotteryView'].create(container);
 return {view,container,elements,reels,timers,advance(ms){const end=time+ms;for(let i=0;i<1000;i++){const next=[...timers].filter(([,t])=>t.due<=end).sort((a,b)=>a[1].due-b[1].due)[0];if(!next)break;time=next[1].due;timers.delete(next[0]);next[1].fn();}time=end;}};
}
test('画面の待ちは8件で打ち切り、停止でタイマーを消して再接続では過去を回さない',()=>{
 const f=viewFixture(),results=Array.from({length:100},(_,i)=>({id:i+1,number:i+1,symbols:[0,1,2],match:'none'})),state={enabled:true,revision:1,total:100,recent:results.slice(-8)};
 f.view.render({kind:'batch',state,results});f.advance(9000);assert.equal(f.timers.size,0);assert.ok(f.elements['.slot-result'].textContent.includes('レス100'));assert.equal(f.elements['.slot-recent'].children.length,8);
 f.view.disconnect();f.view.render({kind:'state',state});assert.equal(f.timers.size,0);assert.ok(f.elements['.slot-result'].textContent.includes('レス100'));
 f.view.render({kind:'batch',state:{...state,revision:2},results:[{...results[0],id:101,number:101}]});assert.equal(f.timers.size,1);f.view.render({kind:'state',state:{enabled:false,revision:3,recent:[]}});f.advance(60000);assert.equal(f.timers.size,0);assert.equal(f.container.hidden,true);assert.equal(f.elements['.slot-result'].textContent,'新着レスを待っています');
});

test('回転中は絵柄を送り、左・中央・右の順で本体の結果へ停止する',()=>{
 const f=viewFixture(),item={id:1,number:1,symbols:[4,4,4],match:'triple'};
 f.view.render({kind:'batch',state:{enabled:true,revision:1,total:1,recent:[item]},results:[item]});
 f.advance(75);assert.ok(f.reels.some(n=>n.textContent!=='７'));
 f.advance(375);assert.equal(f.reels[0].textContent,'７');assert.notEqual(f.reels[1].textContent,'７');
 f.advance(150);assert.equal(f.reels[1].textContent,'７');assert.notEqual(f.reels[2].textContent,'７');
 f.advance(150);assert.ok(f.reels.every(n=>n.textContent==='７'));assert.ok(f.elements['.slot-result'].textContent.includes('3つそろった'));
 f.view.destroy();assert.equal(f.timers.size,0);
});

test('本体再起動後の番号が1に戻っても、同じブラウザの再接続で演出を再開できる',()=>{
 for(const kind of ['slot','lottery']){
  const f=viewFixture(kind),item=kind==='slot'?{id:100,number:100,symbols:[0,1,2],match:'none'}:{id:100,number:100,color:'blue'};
  f.view.render({kind:'state',state:{enabled:true,revision:10,total:100,recent:[item]}});f.view.disconnect();
  f.view.render({kind:'state',state:{enabled:true,revision:0,total:0,recent:[]}});
  const fresh={...item,id:1,number:1};f.view.render({kind:'batch',state:{enabled:true,revision:1,total:1,recent:[fresh]},results:[fresh]});
  assert.equal(f.timers.size,1,kind);f.advance(1000);assert.ok(f.elements[kind==='slot'?'.slot-result':'.lottery-result'].textContent.includes('レス1'));f.view.destroy();
 }
});

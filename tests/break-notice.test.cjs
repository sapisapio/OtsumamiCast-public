// 休憩・お知らせ（お試し機能）：出す・下ろす・数え下ろし・よく使う文言・保存・権限
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {BreakNotice,LIMITS,DEFAULT_PRESETS}=require('../server/break-notice');
const {registerBreakNotice}=require('../ipc/break-notice-handlers');

function fixture(opts={}){
  const messages=[];const manager={clients:new Map(),sendTo:(ws,m)=>messages.push({ws,...m})};
  let clock=1_000_000;const notice=new BreakNotice(manager,{now:()=>clock,...opts});
  const viewer=()=>{const ws={readyState:1,bufferedAmount:0};manager.clients.set(ws,{role:'viewer'});return ws;};
  return {notice,manager,messages,viewer,advance:ms=>{clock+=ms;},last:ws=>messages.filter(m=>m.ws===ws).at(-1)?.state};
}

test('オフの間は出せず、オフにすると出していたものも下ろす',()=>{
  const f=fixture();const ws=f.viewer();
  assert.throws(()=>f.notice.show('休憩中',5),/お試し機能/);
  f.notice.handle(ws,{action:'state'});assert.equal(f.last(ws).enabled,false);
  f.notice.setEnabled(true);f.notice.show('休憩中',5);assert.equal(f.last(ws).notice.text,'休憩中');
  f.notice.setEnabled(false);assert.equal(f.last(ws).enabled,false);
  f.notice.setEnabled(true);assert.equal(f.notice.current,null);// オンに戻しても勝手に出ない
  f.notice.shutdown();
});

test('残り時間を渡し、時間がたつと減る。数えないときは残りを渡さない',()=>{
  const f=fixture();f.notice.setEnabled(true);const ws=f.viewer();
  f.notice.show('  ごはん休憩  ',10);
  assert.deepEqual(f.last(ws).notice,{text:'ごはん休憩',remaining:600000});
  f.advance(4*60000);assert.equal(f.notice.publicSnapshot().notice.remaining,360000);
  f.advance(60*60000);assert.equal(f.notice.publicSnapshot().notice.remaining,0);// 時間が過ぎても文言は残る
  f.notice.show('まもなく再開',0);assert.equal(f.notice.publicSnapshot().notice.remaining,null);
  f.notice.clear();assert.equal(f.last(ws).enabled,false);
  f.notice.shutdown();
});

test('文言と時間の検査（長さ・制御文字・範囲外の分）',()=>{
  const f=fixture();f.notice.setEnabled(true);
  for(const bad of ['','   ','x'.repeat(LIMITS.text+1),'a\u0000b',123,null,{}])assert.throws(()=>f.notice.show(bad,5),/文言/);
  for(const bad of [-1,1.5,LIMITS.minutes+1,'5',NaN,Infinity,null])assert.throws(()=>f.notice.show('休憩中',bad),/時間/);
  assert.equal(f.notice.show('x'.repeat(LIMITS.text),LIMITS.minutes).current.text.length,LIMITS.text);
  f.notice.shutdown();
});

test('配信の画面には出すと決めたときだけ渡し、リスナーからは出せない（状態の取り直しは1秒に1回）',async()=>{
  const f=fixture();f.notice.setEnabled(true);const ws=f.viewer();
  f.notice.show('休憩中',5);assert.equal(f.notice.publicSnapshot({stream:true}).notice.text,'休憩中');
  await f.notice.setShowOnStream(false);assert.equal(f.notice.publicSnapshot({stream:true}).enabled,false);assert.equal(f.last(ws).notice.text,'休憩中');
  const before=f.messages.length;f.notice.handle(ws,{action:'show',text:'乗っ取り'});f.notice.handle(ws,{action:'state'});f.notice.handle(ws,{action:'state'});
  assert.equal(f.messages.length,before+1);assert.equal(f.notice.current.text,'休憩中');
  // リスナー以外の役や、詰まっている接続には送らない
  const host={readyState:1,bufferedAmount:0};f.manager.clients.set(host,{role:'host'});const busy=f.viewer();busy.bufferedAmount=200*1024;
  const n=f.messages.length;f.notice.show('まもなく再開',0);assert.equal(f.messages.filter(m=>m.ws===host||m.ws===busy).length,0);assert.ok(f.messages.length>n);
  f.notice.shutdown();
});

test('よく使う文言を足す・消す（同じもの・数の上限）',async()=>{
  const f=fixture();f.notice.setEnabled(true);
  assert.deepEqual(f.notice.presets,DEFAULT_PRESETS);
  await assert.rejects(f.notice.addPreset('休憩中'),/同じ/);
  await f.notice.removePreset('休憩中');assert.ok(!f.notice.presets.includes('休憩中'));
  while(f.notice.presets.length<LIMITS.presets)await f.notice.addPreset('文言'+f.notice.presets.length);
  await assert.rejects(f.notice.addPreset('もう1つ'),/までです/);
  f.notice.shutdown();
});

test('文言を変えるまでファイルを作らず、出しているお知らせは保存しない。壊れていたら退避する',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-notice-'));
  try{
    const file=path.join(dir,'break-notice.json');
    const f=fixture();await f.notice.initialize(file);f.notice.setEnabled(true);f.notice.show('休憩中',5);assert.equal(fs.existsSync(file),false);
    await f.notice.addPreset('トイレ休憩');await f.notice.setShowOnStream(false);f.notice.shutdown();
    const g=fixture();await g.notice.initialize(file);g.notice.setEnabled(true);
    assert.ok(g.notice.presets.includes('トイレ休憩'));assert.equal(g.notice.showOnStream,false);assert.equal(g.notice.current,null);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file,'utf8'))).sort(),['presets','showOnStream','version']);
    fs.writeFileSync(file,JSON.stringify({version:1,showOnStream:true,presets:['a\u0000']}));
    const h=fixture();await h.notice.initialize(file);assert.match(h.notice.error,/退避/);assert.deepEqual(h.notice.presets,DEFAULT_PRESETS);
    assert.ok(fs.readdirSync(dir).some(n=>n.includes('.corrupt-')));
    g.notice.shutdown();h.notice.shutdown();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('IPC：出す・消すは本体だけ、配信の画面は見るだけ',async()=>{
  const handlers={},sent=[];let listener;const calls=[];
  const server={ready:Promise.resolve(),getBreakNotice:()=>({h:1}),getBreakNoticeStream:()=>({s:1}),breakNoticeAction:(...a)=>{calls.push(a);return 1;},onBreakNotice:cb=>{listener=cb;}};
  registerBreakNotice({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(['main',...v])}})},overlayManager:{sendToOverlay:(...v)=>sent.push(['overlay',...v])}});
  await assert.rejects(handlers['break-notice-action']({app:true},'show','休憩中',5));await assert.rejects(handlers['break-notice-state']({app:true}));
  await assert.rejects(handlers['break-notice-action']({main:true},{}));
  await handlers['break-notice-action']({main:true},'show','休憩中',5,'extra');assert.deepEqual(calls,[['show','休憩中',5]]);
  assert.deepEqual(await handlers['break-notice-stream']({app:true}),{s:1});
  listener({host:{h:2},stream:{s:2}});assert.deepEqual(sent,[['main','break-notice',{h:2}],['overlay','break-notice',{s:2}]]);
});

test('表示部品：残りを時:分:秒にし、文字は textContent で入れる',()=>{
  require('../public/js/break-notice-view.js');
  const {format}=globalThis.BreakNoticeView;
  assert.equal(format(300000),'5:00');assert.equal(format(59001),'1:00');assert.equal(format(3723000),'1:02:03');
  const src=fs.readFileSync(path.join(__dirname,'..','public','js','break-notice-view.js'),'utf8');
  assert.doesNotMatch(src,/innerHTML/);
});

const test=require('node:test'),assert=require('node:assert/strict');
const Avatars=require('../server/listener-avatars');
const {registerVcastControl}=require('../ipc/vcast-control-handlers');
function fixture(){let time=1000,host=true;const messages=[];const manager={clients:new Map(),hasHost:()=>host,normalizeAddress:address=>address,sendTo:(ws,message)=>messages.push({ws,...message})};
 const avatars=new Avatars(manager,{now:()=>time,interval:false});
 function client(address='192.0.2.'+(manager.clients.size+1),role='viewer'){const ws={readyState:1,_socket:{remoteAddress:address}};manager.clients.set(ws,{role});return ws;}
 return {manager,avatars,messages,client,advance(ms=50){time+=ms;avatars.tick();},host(value){host=value;avatars.refresh();}};
}
const join=(a,ws)=>a.handle(ws,{action:'join'});
const input=(a,ws,extra={})=>a.handle(ws,{action:'input',left:false,right:false,jump:false,...extra});
test('許可中の参加者だけが自分の丸を1体持ち、番号・色・所有者をサーバーが決める',()=>{
 const f=fixture(),a=f.avatars,one=f.client(),two=f.client(),host=f.client('192.0.2.99','host'),unknown=f.client('192.0.2.100',null);
 join(a,one);assert.equal(a.players.size,0);a.setAllowed(true);join(a,host);join(a,unknown);assert.equal(a.players.size,0);
 join(a,one);join(a,one);join(a,two);assert.equal(a.players.size,2);assert.notEqual(a.snapshot(one).mineId,a.snapshot(two).mineId);
 assert.notEqual(a.players.get(one).color,a.players.get(two).color);assert.equal(a.snapshot().mineId,null);assert.ok(!JSON.stringify(a.snapshot()).includes('192.0.2'));
 const before=a.players.get(two).x;input(a,one,{right:true,playerId:a.players.get(two).id,x:10000});f.advance(100);assert.equal(a.players.get(two).x,before);assert.ok(a.players.get(one).x<1);
 assert.throws(()=>a.setAllowed('true'));
});
test('参加枠24人・同じ回線3人を守り、満員でも別の接続の丸を奪わない',()=>{
 const f=fixture(),a=f.avatars;a.setAllowed(true);
 for(let i=0;i<4;i++)join(a,f.client('198.51.100.1'));assert.equal(a.players.size,3);
 for(let i=0;i<21;i++)join(a,f.client());assert.equal(a.players.size,24);const extra=f.client();join(a,extra);assert.equal(a.players.size,24);assert.equal(a.snapshot(extra).mineId,null);
 assert.ok(f.messages.at(-1).notice.includes('24人'));
});
test('移動とジャンプは範囲内に収まり、入力連打・不正な値を拒否する',()=>{
 const f=fixture(),a=f.avatars,ws=f.client();a.setAllowed(true);join(a,ws);const p=a.players.get(ws);
 for(let i=0;i<80;i++){input(a,ws,{right:true});f.advance();}assert.equal(p.x,1);
 let peak=0;for(let i=0;i<80;i++){input(a,ws,{left:true,jump:true});f.advance();peak=Math.max(peak,p.y);}assert.equal(p.x,0);assert.ok(peak>.5&&peak<=1);assert.equal(p.y,0);
 f.advance(1000);for(let i=0;i<40;i++)input(a,ws,{right:true});input(a,ws,{left:true});assert.equal(p.input.right,true);assert.equal(p.input.left,false);
 f.advance(1000);a.handle(ws,{action:'input',left:'true',right:false,jump:false});assert.equal(p.input.right,false);
});
test('通信停止で移動を止め、空の通知では5分の無操作退場を延ばさない',()=>{
 const f=fixture(),a=f.avatars,ws=f.client();a.setAllowed(true);join(a,ws);input(a,ws,{right:true});
 for(let i=0;i<20;i++)f.advance();const x=a.players.get(ws).x;for(let i=0;i<20;i++)f.advance();assert.equal(a.players.get(ws).x,x);
 f.advance(297900);input(a,ws);a.handle(ws,{action:'state'});assert.equal(a.players.size,1);f.advance(101);assert.equal(a.players.size,0);assert.equal(a.allowed,true);
});
test('退場・切断・配信者の全員退場・停止・ホスト終了で丸を片付ける',()=>{
 const f=fixture(),a=f.avatars,one=f.client(),two=f.client();a.setAllowed(true);join(a,one);join(a,two);a.clear();join(a,one);assert.equal(a.players.size,0);
 f.advance(10001);join(a,one);assert.equal(a.players.size,1);a.handle(one,{action:'leave'});assert.equal(a.players.size,0);
 join(a,two);f.manager.clients.delete(two);a.disconnect(two);assert.equal(a.players.size,0);join(a,one);f.host(false);assert.equal(a.players.size,0);assert.equal(a.allowed,false);f.host(true);assert.equal(a.enabled(),false);
 a.setAllowed(true);join(a,one);a.setAllowed(false);assert.equal(a.players.size,0);
});
test('位置の連続配信は参加者とホストだけに送り、待機中と遅い接続には積み増さない',()=>{
 const f=fixture(),a=f.avatars,one=f.client(),two=f.client(),waiting=f.client(),host=f.client('192.0.2.99','host');a.setAllowed(true);join(a,one);join(a,two);f.messages.length=0;
 let updates=0;a.on('changed',()=>updates++);
 for(let i=0;i<20;i++){input(a,one,{right:true});f.advance();}
 assert.ok(updates<=10);assert.ok(f.messages.some(m=>m.ws===two));assert.ok(f.messages.some(m=>m.ws===host));assert.ok(!f.messages.some(m=>m.ws===waiting));
 f.messages.length=0;waiting.bufferedAmount=200000;a.sendState(waiting);assert.equal(f.messages.length,0);waiting.bufferedAmount=0;a.sendState(waiting);assert.equal(f.messages.length,1);
});
test('丸アバターの許可・全員退場は本体専用で、表示窓は読むだけ',async()=>{
 const handlers={},sent=[];let listener;const server={ready:Promise.resolve(),onVcastControl(){},onListenerAvatars:cb=>listener=cb,getListenerAvatars:()=>({allowed:false,count:0}),allowListenerAvatars:value=>({allowed:value}),clearListenerAvatars:()=>({count:0})};
 registerVcastControl({ipcMain:{handle:(channel,handler)=>handlers[channel]=handler},getServer:()=>server,isMain:e=>e.main===true,isAppSender:e=>e.app===true,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...args)=>sent.push(args)}})},overlayManager:{sendToOverlay:(...args)=>sent.push(args)}});
 for(const channel of ['listener-avatars-allow','listener-avatars-clear'])await assert.rejects(handlers[channel]({app:true},true));
 assert.equal((await handlers['listener-avatars-state']({app:true})).count,0);assert.equal((await handlers['listener-avatars-allow']({main:true},true)).allowed,true);
 listener({count:2});assert.equal(sent.length,2);assert.equal(sent[0][0],'listener-avatars-state');
});
test('実WebSocketで2人が独立して歩き、切断とホスト終了で共有表示を片付ける',{timeout:15000},async t=>{
 const http=require('http'),WebSocket=require('ws'),Manager=require('../server/websocket');const local=http.createServer(),publicServer=http.createServer(),manager=new Manager(null);manager.hasLocalEntrance=true;manager.attach(local,'local');manager.attach(publicServer,'public');
 await Promise.all([new Promise(r=>local.listen(0,'127.0.0.1',r)),new Promise(r=>publicServer.listen(0,'127.0.0.1',r))]);const sockets=[];t.after(()=>{sockets.forEach(ws=>ws.terminate());manager.close();local.close();publicServer.close();});
 const delay=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<150;i++){if(fn())return;await delay(20);}throw Error('丸アバター更新が時間切れ');}
 async function connect(server,role){const ws=new WebSocket('ws://127.0.0.1:'+server.address().port),messages=[];sockets.push(ws);ws.on('message',bytes=>messages.push(JSON.parse(bytes)));await new Promise(r=>ws.once('open',r));ws.send(JSON.stringify({type:'register',role}));await until(()=>messages.some(x=>x.type==='registered'));return {ws,messages};}
 const host=await connect(local,'host'),one=await connect(publicServer,'viewer'),two=await connect(publicServer,'viewer');manager.listenerAvatars.setAllowed(true);
 for(const p of [one,two])p.ws.send(JSON.stringify({type:'listener-avatar',action:'join'}));await until(()=>manager.listenerAvatars.players.size===2);
 const own1=one.messages.findLast(m=>m.type==='listener-avatars-state').state.mineId,own2=two.messages.findLast(m=>m.type==='listener-avatars-state').state.mineId;assert.notEqual(own1,own2);
 one.ws.send(JSON.stringify({type:'listener-avatar',action:'input',left:false,right:true,jump:true,id:own2,x:-1000}));await until(()=>[...manager.listenerAvatars.players.values()].some(p=>p.id===own1&&p.y>0));
 await until(()=>two.messages.some(m=>m.state?.players?.some(p=>p.id===own1&&p.y>0)));
 one.ws.terminate();await until(()=>manager.listenerAvatars.players.size===1);host.ws.terminate();await until(()=>!manager.listenerAvatars.allowed);assert.equal(manager.listenerAvatars.players.size,0);
});

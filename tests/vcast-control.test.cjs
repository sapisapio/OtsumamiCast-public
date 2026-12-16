const test=require('node:test'),assert=require('node:assert/strict');
const Control=require('../server/vcast-control');
const {registerVcastControl}=require('../ipc/vcast-control-handlers');
const WebSocket=require('ws');
function fixture(){let time=1000,host=true,visible=true,position='bottom-center';const a={readyState:1},b={readyState:1},unknown={readyState:1},hostSocket={readyState:1};const messages=[];
 const manager={clients:new Map([[a,{role:'viewer'}],[b,{role:'viewer'}],[unknown,{role:null}],[hostSocket,{role:'host'}]]),hasHost:()=>host,vcastConfig:{getAll:()=>({enabled:visible,avatarImage:'/images/test.png',position})},sendTo:(ws,message)=>messages.push({ws,...message})};
 const control=new Control(manager,{now:()=>time,interval:false});
 return {a,b,unknown,hostSocket,manager,control,messages,advance(ms=50){time+=ms;control.tick();},now:()=>time,host:value=>{host=value;control.refresh();},visible:value=>{visible=value;control.refresh();},position:value=>{position=value;control.refresh();}};
}
const input=(control,ws,values={})=>control.handle(ws,{action:'input',left:false,right:false,jump:false,...values});
test('先着1名だけが操作権を持ち、他人・ホスト・未参加の操作では座標が変わらない',()=>{
 const f=fixture(),c=f.control;c.handle(f.a,{action:'claim'});assert.equal(c.snapshot().occupied,false);c.setAllowed(true);f.position('bottom-left');assert.equal(c.x,0);f.position('bottom-center');assert.equal(c.x,.5);
 for(const ws of [f.unknown,f.hostSocket])c.handle(ws,{action:'claim'});assert.equal(c.owner,null);
 c.handle(f.a,{action:'claim'});c.handle(f.b,{action:'claim'});assert.equal(c.owner,f.a);assert.equal(c.snapshot(f.a).mine,true);assert.equal(c.snapshot(f.b).mine,false);
 input(c,f.b,{right:true,x:100000,y:100000});f.advance();assert.equal(c.x,.5);assert.equal(c.y,0);
 c.handle(f.a,{action:'input',left:'true',right:false,jump:false});assert.equal(c.lastPacket,1000);
 input(c,f.a,{right:true,x:-999999});f.advance();assert.ok(c.x>.5 && c.x<1);assert.equal(c.y,0);
});
test('左右移動とジャンプは範囲内に収まり、押しっぱなしの再ジャンプを防ぐ',()=>{
 const f=fixture(),c=f.control;c.setAllowed(true);c.handle(f.a,{action:'claim'});
 for(let i=0;i<80;i++){input(c,f.a,{right:true});f.advance();}assert.equal(c.x,1);
 let peak=0;for(let i=0;i<80;i++){input(c,f.a,{left:true,jump:true});f.advance();peak=Math.max(peak,c.y);}assert.equal(c.x,0);assert.ok(peak>.5&&peak<=1);assert.equal(c.y,0);
 input(c,f.a,{jump:false});input(c,f.a,{jump:true});f.advance();assert.ok(c.y>0);
});
test('入力が途切れたら移動を止め、無操作30秒では空の通知があっても操作権を返す',()=>{
 const f=fixture(),c=f.control;c.setAllowed(true);c.handle(f.a,{action:'claim'});input(c,f.a,{right:true});
 for(let i=0;i<20;i++)f.advance();const x=c.x;for(let i=0;i<20;i++)f.advance();assert.equal(c.x,x);assert.equal(c.owner,f.a);
 for(let i=0;i<300;i++){input(c,f.a);f.advance(100);}assert.equal(c.owner,null);assert.equal(c.x,.5);
});
test('配信者の解除・切断・ホスト停止・アバター非表示で操作権を解放する',()=>{
 const f=fixture(),c=f.control;c.setAllowed(true);c.handle(f.a,{action:'claim'});c.revoke();c.handle(f.a,{action:'claim'});assert.equal(c.owner,null);
 c.handle(f.b,{action:'claim'});assert.equal(c.owner,f.b);f.manager.clients.delete(f.b);c.disconnect(f.b);assert.equal(c.owner,null);
 f.advance(10001);c.handle(f.a,{action:'claim'});assert.equal(c.owner,f.a);f.visible(false);assert.equal(c.owner,null);assert.equal(c.snapshot().enabled,false);
 f.visible(true);c.handle(f.a,{action:'claim'});assert.equal(c.owner,f.a);f.host(false);assert.equal(c.allowed,false);assert.equal(c.owner,null);f.host(true);assert.equal(c.snapshot().enabled,false);
});
test('入力連打を制限し、配信待ちが多い接続へ状態を積み増さない',()=>{
 const f=fixture(),c=f.control;c.setAllowed(true);c.handle(f.a,{action:'claim'});
 for(let i=0;i<40;i++)input(c,f.a,{right:true});input(c,f.a,{left:true});assert.equal(c.input.right,true);assert.equal(c.input.left,false);
 f.messages.length=0;f.b.bufferedAmount=200000;c.sendState(f.b);assert.equal(f.messages.length,0);
});
test('操作許可と強制解除のIPCは本体だけが使え、表示窓には状態取得だけを渡す',async()=>{
 const handlers={},events=[];let subscriber;const server={ready:Promise.resolve(),getVcastControl:()=>({allowed:false}),allowVcastControl:value=>{assert.equal(typeof value,'boolean');return {allowed:value};},revokeVcastControl:()=>({occupied:false}),onVcastControl:callback=>subscriber=callback};
 registerVcastControl({ipcMain:{handle:(channel,handler)=>handlers[channel]=handler},isMain:e=>e.main===true,isAppSender:e=>e.app===true,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...args)=>events.push(args)}})},overlayManager:{sendToOverlay:(...args)=>events.push(args)}});
 await assert.rejects(handlers['vcast-control-allow']({app:true},true));await assert.rejects(handlers['vcast-control-revoke']({app:true}));
 assert.equal((await handlers['vcast-control-state']({app:true})).allowed,false);assert.equal((await handlers['vcast-control-allow']({main:true},true)).allowed,true);
 subscriber({occupied:true});assert.equal(events.length,2);
});

test('公開リスナーの実WebSocketでも競合と切断を処理し、ホスト終了で許可を閉じる',{timeout:15000},async t=>{
 const http=require('http'),Manager=require('../server/websocket');const local=http.createServer(),publicServer=http.createServer();const manager=new Manager(null,null,null,null,null,null,{getAll:()=>({enabled:true,avatarImage:'/images/test.png',position:'bottom-center'})});manager.hasLocalEntrance=true;manager.attach(local,'local');manager.attach(publicServer,'public');
 await Promise.all([new Promise(r=>local.listen(0,'127.0.0.1',r)),new Promise(r=>publicServer.listen(0,'127.0.0.1',r))]);
 const sockets=[];t.after(()=>{sockets.forEach(ws=>ws.terminate());manager.close();local.close();publicServer.close();});
 const delay=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<150;i++){if(fn())return;await delay(20);}throw Error('状態更新が時間切れ');}
 async function connect(server,role){const ws=new WebSocket('ws://127.0.0.1:'+server.address().port),messages=[];sockets.push(ws);ws.on('message',bytes=>messages.push(JSON.parse(bytes)));await new Promise(r=>ws.once('open',r));ws.send(JSON.stringify({type:'register',role}));await until(()=>messages.some(x=>x.type==='registered'));return {ws,messages};}
 const host=await connect(local,'host'),a=await connect(publicServer,'viewer'),b=await connect(publicServer,'viewer');manager.vcastControl.setAllowed(true);
 a.ws.send(JSON.stringify({type:'vcast-control',action:'claim'}));b.ws.send(JSON.stringify({type:'vcast-control',action:'claim'}));await until(()=>[a,b].some(c=>c.messages.some(x=>x.state?.mine)));
 const owner=manager.vcastControl.owner;assert.ok(owner);assert.equal(manager.vcastControl.snapshot().occupied,true);
 const first=a.messages.some(x=>x.state?.mine)?a:b,other=first===a?b:a;
 first.ws.send(JSON.stringify({type:'vcast-control',action:'input',left:false,right:true,jump:true}));await until(()=>manager.vcastControl.y>0);assert.ok(manager.vcastControl.x>=.5);
 first.ws.terminate();await until(()=>!manager.vcastControl.owner);
 other.ws.send(JSON.stringify({type:'vcast-control',action:'claim'}));await until(()=>!!manager.vcastControl.owner);
 host.ws.terminate();await until(()=>!manager.vcastControl.allowed);assert.equal(manager.vcastControl.owner,null);
});

const test=require('node:test'),assert=require('node:assert/strict');
const {DrawingRoom}=require('../server/drawing-room');
const DrawingPixels=require('../public/js/drawing-pixels');
const {registerDrawing}=require('../ipc/drawing-handlers');
const sharp=require('sharp');
const line={color:'#ef4444',width:5,points:[[0,0],[100,100]]};
function fixture(){
 let time=1000,host=true;const messages=[],stamps=[];
 const manager={clients:new Map(),hasHost:()=>host,normalizeAddress:x=>x,sendTo:(ws,message)=>messages.push({ws,...message}),stampConfig:{config:{maxStampBroadcastsPerMinute:120}}};
 const room=new DrawingRoom(manager,{now:()=>time});room.on('stamp',s=>stamps.push(s));
 function client(address='192.0.2.'+(manager.clients.size+1),role='viewer'){const ws={readyState:1,bufferedAmount:0,_socket:{remoteAddress:address}};manager.clients.set(ws,{role});return ws;}
 return {room,manager,messages,stamps,client,advance(ms=1000){time+=ms;},host(value){host=value;room.refresh();}};
}
const watch=(f,ws)=>f.room.handle(ws,{action:'watch',watch:true});
const draw=(f,ws,stroke=line,extra={})=>f.room.handle(ws,{action:'stroke',epoch:f.room.epoch,stroke,...extra});
// 送る絵（赤い点のある透明なPNG）。stamp は配信者側の読み直しを待つ。
let dotImage;
async function image(width=64,height=64,format='png',alpha=255){
 const raw=Buffer.alloc(width*height*4);raw.set([239,68,68,alpha],(Math.floor(height/2)*width+Math.floor(width/2))*4);
 const out=await sharp(raw,{raw:{width,height,channels:4}})[format]().toBuffer();return `data:image/${format};base64,`+out.toString('base64');
}
const stamp=async(f,ws,data)=>{await f.room.handle(ws,{action:'stamp',image:data??(dotImage??=await image())});};
test('お絵かきは初期停止で、配信者の許可と購読済みリスナーだけが描ける',()=>{
 const f=fixture(),one=f.client(),two=f.client(),host=f.client(undefined,'host');watch(f,one);draw(f,one);assert.equal(f.room.version,0);
 f.room.setAllowed(true);watch(f,one);draw(f,two);draw(f,host);assert.equal(f.room.version,0);draw(f,one);assert.equal(f.room.version,1);
 f.room.handle(one,{action:'clear'});f.room.handle(one,{action:'allow',allowed:false});assert.equal(f.room.version,1);assert.equal(f.room.allowed,true);
 assert.throws(()=>f.room.setAllowed('true'));assert.throws(()=>f.room.setStampsAllowed('true'));
});
test('線の色・太さ・点数・座標を検証し、画像や外部URLは受け付けない',()=>{
 const f=fixture(),ws=f.client();f.room.setAllowed(true);watch(f,ws);
 for(const stroke of [{color:'url(https://example.com)',width:5,points:[[1,1]]},{...line,width:999},{...line,points:[[NaN,2]]},{...line,points:[[-1,2]]},{...line,points:[[769,2]]},{...line,points:[[1.5,2]]},{...line,points:[]},{...line,points:Array(33).fill([1,1])},{fileData:'data:image/png;base64,abc',url:'file:///private'}]){draw(f,ws,stroke);}
 assert.equal(f.room.version,0);draw(f,ws,{...line,points:[[512,512]]});assert.equal(f.room.version,1);
 assert.deepEqual(Object.keys(f.messages.at(-1).event.stroke),['tool','color','width','points','group']);
});
test('複数人の線を順番に共有し、後から来た参加者も同じ絵を取得できる',()=>{
 const f=fixture(),a=f.client(),b=f.client(),waiting=f.client();f.room.setAllowed(true);watch(f,a);watch(f,b);f.messages.length=0;
 draw(f,a);draw(f,b,{...line,color:'#3b82f6'});assert.equal(f.room.version,2);assert.equal(f.messages.filter(m=>m.ws===waiting).length,0);
 assert.equal(f.messages.filter(m=>m.ws===a&&m.event.kind==='stroke').length,2);watch(f,waiting);const raster=DrawingPixels.create(768,512);raster.apply(f.messages.at(-1).event.patch);
 assert.deepEqual(raster.pixels,f.room.board.raster.pixels);
 assert.ok(!JSON.stringify(f.room.snapshot()).includes('192.0.2'));
 const event=f.messages.find(m=>m.event.kind==='stroke').event;const saved=event.stroke.points[0][0];
 line.points[0][0]=12;assert.equal(event.stroke.points[0][0],saved);line.points[0][0]=0;
});
test('以前の点数・線の上限を超えても下絵を保持し、直近の5操作だけ残る',()=>{
 const f=fixture(),ws=f.client();f.room.setAllowed(true);watch(f,ws);
 draw(f,ws,{...line,points:[[150,150]]});
 for(let i=0;i<530;i++){
  draw(f,ws,{...line,points:Array.from({length:32},(_,n)=>[n,n])});
  f.advance();
 }
 assert.equal(f.room.version,531);
 assert.equal(f.room.board.groups.size,5);
 for(let i=0;i<6;i++){
  f.room.handle(ws,{action:'undo',epoch:f.room.epoch});
  f.advance();
 }
 assert.equal(f.room.version,536);
 assert.equal(f.room.board.raster.pixels[150*768+150],1);
 assert.equal(f.room.board.raster.pixels[10*768+10],1);
});

test('同じ回線の描画連打と全体の同時描画を制限し、接続し直しても上限を引き継ぐ',()=>{
 const f=fixture(),a=f.client('198.51.100.1'),b=f.client('198.51.100.1');f.room.setAllowed(true);watch(f,a);watch(f,b);
 for(let i=0;i<30;i++)draw(f,a);draw(f,b);assert.equal(f.room.version,20);
 f.advance();for(let j=0;j<5;j++){const ws=f.client();watch(f,ws);for(let i=0;i<20;i++)draw(f,ws);}assert.equal(f.room.version,100);
 f.room.disconnect(a);f.advance(61000);watch(f,b);draw(f,b);assert.equal(f.room.version,101);assert.ok(f.room.rates.size<5);
});
test('購読は既定32人・同じ回線1人までで、遅い接続へ積み増さず切断で枠を解放する',()=>{
 const f=fixture();f.room.setAllowed(true);const a=f.client('198.51.100.1');watch(f,a);for(let i=0;i<3;i++)watch(f,f.client('198.51.100.1'));assert.equal(f.room.watchers.size,1);
 assert.match(f.messages.at(-1).event.text,/同じ回線から1人/);
 for(let i=0;i<31;i++){watch(f,f.client());f.advance();}watch(f,f.client());assert.equal(f.room.watchers.size,32);
 f.messages.length=0;a.bufferedAmount=200000;draw(f,a);assert.ok(!f.messages.some(m=>m.ws===a));f.room.disconnect(a);assert.equal(f.room.watchers.size,31);
});
test('ホストが入室上限を設定し、既存の参加者を保って次の入室から適用する',()=>{
 const f=fixture(),saved=[];f.room.remember({allowed:true},settings=>saved.push(settings));
 const a=f.client(),b=f.client(),c=f.client();watch(f,a);watch(f,b);
 for(const bad of [0,33,1.5,'2',null])assert.throws(()=>f.room.setMaxWatchers(bad));
 f.room.setMaxWatchers(1);assert.equal(f.room.watchers.size,2);
 assert.deepEqual(saved.at(-1),{allowed:true,stamps:false,maxWatchers:1});
 watch(f,c);assert.match(f.messages.at(-1).event.text,/満員です（1人まで）/);
 f.room.disconnect(b);watch(f,c);assert.equal(f.room.watchers.has(c),false);
 f.room.disconnect(a);watch(f,c);assert.equal(f.room.watchers.has(c),true);
 const restarted=fixture();restarted.room.remember(saved.at(-1));
 assert.equal(restarted.room.meta().wanted.maxWatchers,1);
 restarted.room.remember({maxWatchers:999});assert.equal(restarted.room.meta().wanted.maxWatchers,32);
});
test('全体の取り直しを抑えつつ、通知を落とした接続は版の比較で復帰する',()=>{
 const f=fixture(),a=f.client();f.room.setAllowed(true);watch(f,a);draw(f,a);f.messages.length=0;
 watch(f,a);assert.equal(f.messages[0].event.kind,'meta');f.advance();f.room.handle(a,{action:'state',epoch:0,version:-1});assert.equal(f.messages.at(-1).event.kind,'snapshot');assert.ok(f.messages.at(-1).event.patch.data.length>0);
 const length=f.messages.length;f.room.handle(a,{action:'state',epoch:0,version:-1});assert.equal(f.messages.length,length);
 f.room.handle(a,{action:'watch',watch:false});assert.ok(!f.room.watchers.has(a));
});
test('個人の絵だけを完成時に送り、共有の許可・購読は不要。回線10秒・全体2秒と20回/分を守る',async()=>{
 const f=fixture(),a=f.client(),b=f.client();await stamp(f,a);assert.equal(f.stamps.length,0);f.room.setStampsAllowed(true);await stamp(f,a);assert.equal(f.stamps.length,1);
 assert.equal(f.room.allowed,false);assert.equal(f.room.watchers.size,0);assert.equal(f.room.version,0);
 const sent=await sharp(Buffer.from(f.stamps[0].png,'base64')).metadata();assert.equal(sent.format,'png');assert.equal(sent.width,64);
 await stamp(f,a);await stamp(f,b);assert.equal(f.stamps.length,1);f.advance(10000);await stamp(f,a);assert.equal(f.stamps.length,2);
 for(let i=0;i<25;i++){f.advance(2000);await stamp(f,f.client());}assert.ok(f.stamps.length>=20);assert.ok(f.room.stampTimes.length<=20);
 // 古い「線の記録」や「共有の絵を送信」は受け付けない。
 f.advance(10000);f.room.setAllowed(true);watch(f,b);draw(f,b);const before=f.stamps.length;
 await f.room.handle(b,{action:'stamp',epoch:f.room.epoch});await f.room.handle(b,{action:'stamp',strokes:[{...line,group:1}]});assert.equal(f.stamps.length,before);
});

test('他人と交差するペンの操作をまとめて戻し、再接続では所有権を引き継がない',()=>{
 const f=fixture(),a=f.client(),b=f.client();f.room.setAllowed(true);watch(f,a);watch(f,b);
 const first={...line,points:[[20,20],[40,20]]},second={...line,color:'#3b82f6',points:[[30,10],[30,30]]};
 draw(f,a,first,{gesture:'a'});draw(f,b,second,{gesture:'b'});draw(f,a,first,{gesture:'a'});
 const events=f.messages.filter(m=>m.ws===a&&m.event.kind==='stroke').map(m=>m.event);
 assert.equal(events[0].stroke.group,events[2].stroke.group);
 assert.notEqual(events[0].stroke.group,events[1].stroke.group);
 const live=DrawingPixels.create(768,512);
 for(const e of events)live.draw(e.stroke);
 f.room.handle(a,{action:'undo',epoch:f.room.epoch,group:events[1].stroke.group});
 const undo=f.messages.at(-1).event;
 assert.equal(undo.group,events[0].stroke.group);
 live.apply(undo.patch);
 assert.equal(live.pixels[20*768+30],4);
 assert.equal(live.pixels[20*768+20],DrawingPixels.transparent);
 assert.deepEqual(live.pixels,f.room.board.raster.pixels);
 const n=f.room.version;f.room.handle(a,{action:'undo',epoch:f.room.epoch});assert.equal(f.room.version,n);
 f.room.disconnect(b);const replacement=f.client(b._socket.remoteAddress);watch(f,replacement);
 f.room.handle(replacement,{action:'undo',epoch:f.room.epoch});assert.equal(f.room.version,n);
 assert.ok(!JSON.stringify(f.room.snapshot()).includes('remoteAddress'));
});

test('焼き込んだ描画中のペンと残っている操作が交差しても表示順を維持する',()=>{
 const f=fixture(),a=f.client(),b=f.client();f.room.setAllowed(true);watch(f,a);watch(f,b);
 const mark=(color,point)=>({...line,color,points:[point]});
 draw(f,a,mark('#ef4444',[30,30]),{gesture:'long'});
 draw(f,b,mark('#3b82f6',[30,30]),{gesture:'blue'});
 for(let i=0;i<4;i++)draw(f,b,mark('#22c55e',[10*i,60]),{gesture:'green-'+i});
 assert.equal(f.room.board.groups.size,5);
 draw(f,a,mark('#ef4444',[32,32]),{gesture:'long'});
 const n=f.room.version;
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});
 assert.equal(f.room.version,n);
 for(let i=0;i<5;i++){f.room.handle(b,{action:'undo',epoch:f.room.epoch});f.advance();}
 assert.equal(f.room.board.raster.pixels[30*768+30],1);
 assert.equal(f.room.board.raster.pixels[32*768+32],1);
});

test('共有の消しゴムは透明に戻し、塗りつぶしは連打だけ制限する',()=>{
 const f=fixture(),a=f.client();f.room.setAllowed(true);watch(f,a);
 draw(f,a,{...line,tool:'fill',points:[[600,400]]});
 assert.equal(f.room.board.raster.pixels[20*768+20],1);
 draw(f,a,{...line,tool:'eraser',width:20});
 assert.equal(f.room.board.raster.pixels[20*768+20],DrawingPixels.transparent);
 assert.equal(f.room.board.raster.pixels[10*768+32],1);
 const n=f.room.version;
 for(const tool of ['image','undo','clear'])draw(f,a,{...line,tool});
 draw(f,a,{...line,tool:'fill'});assert.equal(f.room.version,n);
 draw(f,a,{...line,tool:'fill',points:[[1,1]]});
 draw(f,a,{...line,tool:'fill',points:[[2,2]]});assert.equal(f.room.version,n+1);
 for(let i=0;i<35;i++){f.advance();draw(f,a,{...line,tool:'fill',points:[[1,1]]});}
 assert.equal(f.room.version,n+36);
 assert.ok(Buffer.byteLength(JSON.stringify(f.messages.find(m=>m.event.kind==='stroke')))<700);
});

test('共有画像と部分更新を圧縮して復元できる',()=>{
 const { create }=DrawingPixels;
 const first=create(768,512),second=create(768,512);
 let value=1;
 for(let i=0;i<first.pixels.length;i++){
  value=(Math.imul(value,1664525)+1013904223)>>>0;
  first.pixels[i]=value>>>29;
 }
 second.apply(first.encode());
 assert.deepEqual(second.pixels,first.pixels);
 const draw={...line,color:'#22c55e',points:[[1,3],[6,12]]};
 const patch=first.encode(first.draw(draw));
 second.apply(patch);
 assert.deepEqual(second.pixels,first.pixels);
 assert.throws(()=>second.apply({...patch,data:'AAA='}));
});

test('個人スタンプは512×512までのPNG/WebPの1枚絵だけを受け取り、作り直したPNGを渡す',async()=>{
 const f=fixture(),a=f.client();f.room.setStampsAllowed(true);
 const jpeg='data:image/jpeg;base64,'+(await sharp({create:{width:8,height:8,channels:3,background:'#ef4444'}}).jpeg().toBuffer()).toString('base64');
 const bad=[undefined,42,'data:image/png;base64,abc',await image(64,64,'png',0),await image(513,8),jpeg,'data:image/png;base64,'+'A'.repeat(250000),'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='];
 for(const data of bad){f.advance(10000);await f.room.handle(a,{action:'stamp',image:data});}assert.equal(f.stamps.length,0);
 assert.ok(f.messages.some(m=>/読み込めません/.test(m.message??m.text??JSON.stringify(m))));
 f.advance(10000);await stamp(f,a,await image(512,512,'webp'));assert.equal(f.stamps.length,1);
 const sent=await sharp(Buffer.from(f.stamps[0].png,'base64')).metadata();assert.equal(sent.format,'png');assert.equal(sent.width,512);assert.equal(sent.hasAlpha,true);
 f.host(false);f.advance(10000);await stamp(f,a);assert.equal(f.stamps.length,1);
});

test('通常スタンプの全体停止・上限をお絵かき送信で迂回させない',async()=>{
 const f=fixture(),ws=f.client();f.room.setAllowed(true);f.room.setStampsAllowed(true);watch(f,ws);draw(f,ws);
 f.manager.stampConfig.config.maxStampBroadcastsPerMinute=-1;await stamp(f,ws);assert.equal(f.stamps.length,0);
 f.advance(10000);f.manager.stampConfig.config.maxStampBroadcastsPerMinute=1;f.manager.stampBroadcastWindow=[11000];await stamp(f,ws);assert.equal(f.stamps.length,0);
 f.advance(60000);await stamp(f,ws);assert.equal(f.stamps.length,1);assert.equal(f.manager.stampBroadcastWindow.length,1);
});
test('配信者の消去・停止・ホスト終了で絵を消し、消去前の遅延入力を拒否する',()=>{
 const f=fixture(),a=f.client();f.room.setAllowed(true);f.room.setStampsAllowed(true);watch(f,a);draw(f,a);const epoch=f.room.epoch;
 f.room.setAllowed(true);assert.equal(f.room.version,1);f.room.clear();draw(f,a,line,{epoch});assert.equal(f.room.version,0);assert.equal(f.room.stampsAllowed,true);
 draw(f,a);f.room.setAllowed(false);assert.equal(f.room.version,0);assert.equal(f.room.stampsAllowed,true);f.room.setStampsAllowed(false);
 f.room.setAllowed(true);f.room.setStampsAllowed(true);watch(f,a);draw(f,a);f.host(false);assert.equal(f.room.allowed,false);assert.equal(f.room.version,0);assert.equal(f.room.stampsAllowed,false);f.host(true);assert.equal(f.room.enabled(),true);assert.equal(f.room.stampsAllowed,true);assert.equal(f.room.version,0);
});
test('お絵かきとスタンプ送信の許可は保存し、配信していない間は止め、次の配信で戻す',()=>{
 const f=fixture(),saved=[];f.host(false);
 f.room.remember({allowed:true,stamps:true},value=>saved.push(value));assert.equal(f.room.allowed,false);assert.equal(f.room.stampsAllowed,false);
 assert.deepEqual(f.room.meta().wanted,{allowed:true,stamps:true,maxWatchers:32});
 f.host(true);assert.equal(f.room.enabled(),true);assert.equal(f.room.stampsAllowed,true);assert.equal(saved.length,0);
 f.room.setStampsAllowed(false);assert.deepEqual(saved.at(-1),{allowed:true,stamps:false,maxWatchers:32});
 f.room.setAllowed(false);assert.deepEqual(saved.at(-1),{allowed:false,stamps:false,maxWatchers:32});f.room.setAllowed(false);assert.equal(saved.length,2);
 f.host(false);f.host(true);assert.equal(f.room.allowed,false);assert.equal(f.room.stampsAllowed,false);
 // 起動時に覚えていた許可は、配信中ならすぐ戻す。
 const g=fixture();g.room.remember({allowed:true,stamps:false});assert.equal(g.room.enabled(),true);assert.equal(g.room.stampsAllowed,false);
 g.room.remember({allowed:'yes',stamps:1});assert.equal(g.room.allowed,false);
});
test('管理IPCは本体だけが使え、表示窓は状態を読むだけ。購読は重複しない',async()=>{
 const handlers={},sent=[];let event,stamp,subscriptions=0;const server={ready:Promise.resolve(),onDrawing:cb=>{event=cb;subscriptions++;},onDrawingStamp:cb=>stamp=cb,getDrawing:()=>({allowed:false}),allowDrawing:v=>({allowed:v}),setDrawingMaxWatchers:v=>({maxWatchers:v}),allowDrawingStamps:v=>({stampsAllowed:v}),clearDrawing:()=>({version:0})};
 registerDrawing({ipcMain:{handle:(name,fn)=>handlers[name]=fn},getServer:()=>server,isMain:e=>e.main,isAppSender:e=>e.app,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(v)}})},overlayManager:{sendToOverlay:(...v)=>sent.push(v)}});
 for(const channel of ['drawing-allow','drawing-max-watchers','drawing-stamps-allow','drawing-clear'])await assert.rejects(handlers[channel]({app:true},true));
 assert.equal((await handlers['drawing-state']({app:true})).allowed,false);await handlers['drawing-state']({app:true});assert.equal(subscriptions,1);
 assert.equal((await handlers['drawing-max-watchers']({main:true},8)).maxWatchers,8);
 assert.equal((await handlers['drawing-allow']({main:true},true)).allowed,true);event({kind:'reset'});stamp({png:'AA=='});assert.equal(sent[0][0],'drawing-event');assert.equal(sent[1][0],'drawing-stamp');
});
test('実WebSocketで同じIPの2枠目を断り、退室後に絵を引き継げる',{timeout:15000},async t=>{
 const http=require('http'),WebSocket=require('ws'),Manager=require('../server/websocket');const local=http.createServer(),publicServer=http.createServer(),manager=new Manager(null);manager.hasLocalEntrance=true;manager.attach(local,'local');manager.attach(publicServer,'public');
 await Promise.all([new Promise(r=>local.listen(0,'127.0.0.1',r)),new Promise(r=>publicServer.listen(0,'127.0.0.1',r))]);const sockets=[];t.after(()=>{sockets.forEach(ws=>ws.terminate());manager.close();local.close();publicServer.close();});
 const delay=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<150;i++){if(fn())return;await delay(20);}throw Error('共有の絵が時間切れ');}
 async function connect(server,role){const ws=new WebSocket('ws://127.0.0.1:'+server.address().port),messages=[];sockets.push(ws);ws.on('message',bytes=>messages.push(JSON.parse(bytes)));await new Promise(r=>ws.once('open',r));ws.send(JSON.stringify({type:'register',role}));await until(()=>messages.some(x=>x.type==='registered'));return {ws,messages};}
 const host=await connect(local,'host'),a=await connect(publicServer,'viewer'),b=await connect(publicServer,'viewer');manager.drawing.setAllowed(true);
 a.ws.send(JSON.stringify({type:'drawing',action:'watch',watch:true}));await until(()=>manager.drawing.watchers.size===1);
 const drawLine=()=>a.ws.send(JSON.stringify({type:'drawing',action:'stroke',epoch:manager.drawing.epoch,stroke:line}));
 drawLine();await until(()=>a.messages.some(m=>m.event?.kind==='stroke'));assert.equal(manager.drawing.version,1);
 assert.ok(!b.messages.some(m=>['stroke','snapshot'].includes(m.event?.kind)));
 b.ws.send(JSON.stringify({type:'drawing',action:'watch',watch:true}));
 await until(()=>b.messages.some(m=>m.event?.text?.includes('同じ回線から1人')));
 assert.equal(manager.drawing.watchers.size,1);
 a.ws.send(JSON.stringify({type:'drawing',action:'watch',watch:false}));await until(()=>manager.drawing.watchers.size===0);
 b.ws.send(JSON.stringify({type:'drawing',action:'watch',watch:true}));
 await until(()=>b.messages.some(m=>m.event?.kind==='snapshot'&&m.event.patch.data.length>0));
 b.ws.send(JSON.stringify({type:'drawing',action:'stroke',epoch:manager.drawing.epoch,stroke:line}));
 await until(()=>b.messages.some(m=>m.event?.kind==='stroke'&&m.event.version===2));
 assert.ok(!a.messages.some(m=>m.event?.kind==='stroke'&&m.event.version===2));
 b.ws.send(JSON.stringify({type:'drawing',action:'clear'}));await delay(30);assert.equal(manager.drawing.version,2);
 host.ws.terminate();await until(()=>!manager.drawing.allowed);assert.equal(manager.drawing.version,0);
});

test('2レイヤーの重なりは描画順に影響されず、塗りつぶしとUndoは操作した層に適用される',()=>{
 const f=fixture(),a=f.client(),b=f.client();
 f.room.setAllowed(true);watch(f,a);watch(f,b);
 const mark=(color,layer)=>({...line,color,layer,width:17,points:[[20,20]]});
 const at=(x,y)=>f.room.board.raster.pixels[y*768+x];
 draw(f,a,mark('#fde047',2));
 draw(f,b,mark('#3b82f6',1));
 assert.equal(at(20,20),9);
 assert.equal(at(35,35),DrawingPixels.transparent);
 const state=f.room.snapshot(),lower=DrawingPixels.create(768,512),upper=DrawingPixels.create(768,512,DrawingPixels.transparent);
 lower.apply(state.patch);upper.apply(state.upper);
 assert.equal(lower.pixels[20*768+20],4);
 assert.equal(upper.pixels[20*768+20],9);
 assert.equal(upper.pixels[35*768+35],DrawingPixels.transparent);
 draw(f,b,{...mark('#22c55e',1),tool:'fill',points:[[45,45]]});
 assert.equal(at(20,20),9);
 assert.equal(at(35,35),3);
 draw(f,a,{...mark('#ef4444',2),tool:'eraser'});
 assert.equal(at(20,20),4);
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});
 assert.equal(at(20,20),9);
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});
 assert.equal(at(20,20),4);
 assert.equal(at(35,35),3);
 assert.equal(f.messages.at(-1).event.layer,2);
 const n=f.room.version;
 draw(f,a,mark('#fde047',3));draw(f,a,{...mark('#fde047',1),width:49});
 assert.equal(f.room.version,n);
});

test('塗りつぶしは前面と背面を重ねた見た目で範囲を決め、選んだ面だけを塗る。受け手の再現もサーバーと一致する',()=>{
 const f=fixture(),a=f.client();f.room.setAllowed(true);watch(f,a);
 const T=DrawingPixels.transparent,at=(layer,x,y)=>f.room.board.layers[layer-1].raster.pixels[y*768+x];
 // 前面に四角い線画を描き、背面の内側だけを塗る。
 const box=[[100,100],[200,100],[200,200],[100,200],[100,100]];
 draw(f,a,{color:'#222222',width:4,layer:2,points:box},{gesture:'box'});
 draw(f,a,{color:'#3b82f6',width:4,layer:1,tool:'fill',points:[[150,150]]});
 assert.equal(at(1,150,150),4);
 assert.equal(at(1,50,50),T);
 assert.equal(at(2,150,150),T);
 assert.equal(f.room.board.raster.pixels[150*768+150],4);
 assert.equal(f.room.board.raster.pixels[50*768+50],T);
 // 同じ見た目の色で塗っても、受け手とサーバーの面の中身がずれない。
 f.advance(1000);
 draw(f,a,{color:'#3b82f6',width:4,layer:2,tool:'fill',points:[[150,150]]});
 const lower=DrawingPixels.create(768,512),upper=DrawingPixels.create(768,512);
 const composite=i=>upper.pixels[i]===T?lower.pixels[i]:upper.pixels[i];
 for(const m of f.messages.filter(m=>m.ws===a&&m.event.kind==='stroke'))
   (m.event.stroke.layer===2?upper:lower).draw(m.event.stroke,null,composite);
 assert.deepEqual(lower.pixels,f.room.board.layers[0].raster.pixels);
 assert.deepEqual(upper.pixels,f.room.board.layers[1].raster.pixels);
 assert.equal(at(2,150,150),4);
});

test('約250色と透明が1画素1バイトで往復し、以前の30色の番号は変えず、色の番号の外は受け付けない',()=>{
 const {colors}=DrawingPixels,n=colors.length;
 assert.ok(n>=200&&n<DrawingPixels.transparent);
 assert.equal(new Set(colors).size,n);
 assert.ok(colors.every(c=>/^#[0-9a-f]{6}$/.test(c)));
 assert.deepEqual(colors.slice(0,8),['#222222','#ef4444','#f59e0b','#22c55e','#3b82f6','#a855f7','#ec4899','#ffffff']);
 assert.equal(colors[29],'#451a03');
 const a=DrawingPixels.create(64,32);
 a.draw({tool:'pen',color:colors[n-1],width:6,points:[[5,5],[40,20]]});
 a.draw({tool:'pen',color:colors[15],width:4,points:[[50,5]]});
 const b=DrawingPixels.create(64,32);b.apply(a.encode());
 assert.deepEqual(b.pixels,a.pixels);
 assert.ok(a.pixels.includes(n-1)&&a.pixels.includes(15)&&a.pixels.includes(DrawingPixels.transparent));
 const bad=btoa(String.fromCharCode(0,n));
 assert.throws(()=>b.apply({x:0,y:0,w:1,h:1,data:bad}),/色が不正/);
});

test('パレットの色はすべて共有できる色で、任意の色は一番近い共有の色に寄せる',()=>{
 const {palette,colorIndex,nearest,colors}=DrawingPixels;
 assert.equal(palette.grays[0][0],'#000000');assert.equal(palette.grays.at(-1)[0],'#ffffff');
 for(const [color] of palette.grays)assert.ok(colorIndex.has(color));
 for(const [,...shades] of palette.hues){assert.equal(shades.length,3);for(const color of shades)assert.ok(colorIndex.has(color));}
 for(const color of colors)assert.equal(nearest(color),color);
 assert.ok(colorIndex.has(nearest('#3d2323')));
 assert.notEqual(nearest('#3d2323'),nearest('#2e2e2e'));
 assert.equal(nearest('url(x)'),null);
});

test('進むは自分が戻した操作をもう一度描き、新しく描くと進めなくなる',()=>{
 const f=fixture(),a=f.client(),b=f.client();f.room.setAllowed(true);watch(f,a);watch(f,b);
 const at=(x,y)=>f.room.board.raster.pixels[y*768+x];
 draw(f,a,{...line,color:'#ef4444',points:[[20,20],[60,20]]},{gesture:'one'});
 draw(f,a,{...line,color:'#3b82f6',tool:'fill',points:[[300,300]]},{gesture:'two'});
 assert.equal(at(300,300),4);
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});f.advance();
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});f.advance();
 assert.equal(at(30,20),DrawingPixels.transparent);assert.equal(at(300,300),DrawingPixels.transparent);
 // 他人は自分の戻した操作を進められない。
 const n=f.room.version;f.room.handle(b,{action:'redo',epoch:f.room.epoch});assert.equal(f.room.version,n);
 const live=DrawingPixels.create(768,512);live.apply(f.room.snapshot().patch);const before=live.pixels.slice();
 f.room.handle(a,{action:'redo',epoch:f.room.epoch});f.advance();
 assert.equal(at(30,20),1);assert.equal(at(300,300),DrawingPixels.transparent);
 const redo=f.messages.filter(m=>m.event.kind==='redo');
 assert.equal(redo.find(m=>m.ws===a).event.mine,true);assert.equal(redo.find(m=>m.ws===b).event.mine,undefined);
 // 受け手は部分画像を当てるだけで同じ絵になる。
 live.apply(redo.at(-1).event.patch);assert.deepEqual(live.pixels,f.room.board.raster.pixels);assert.notDeepEqual(before,live.pixels);
 // 進めた操作はまた戻せる。
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});f.advance();assert.equal(at(30,20),DrawingPixels.transparent);
 f.room.handle(a,{action:'redo',epoch:f.room.epoch});f.advance();assert.equal(at(30,20),1);
 // 新しく描くと、残っていた「進む」は消える。
 draw(f,a,{...line,points:[[500,400]]},{gesture:'three'});f.advance();
 const m=f.room.version;f.room.handle(a,{action:'redo',epoch:f.room.epoch});assert.equal(f.room.version,m);
 assert.equal(at(300,300),DrawingPixels.transparent);
 // 切断すると覚えていた操作も捨てる。
 f.room.handle(a,{action:'undo',epoch:f.room.epoch});f.advance();f.room.disconnect(a);
 assert.equal(f.room.board.redoStacks.size,0);
});

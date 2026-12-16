const test=require('node:test'),assert=require('node:assert/strict');
const Avatars=require('../server/listener-avatars');const {registerVcastControl}=require('../ipc/vcast-control-handlers');
function fixture(){let time=1000,host=true,hostConfig={enabled:false},hostPosition={enabled:false,x:.5,y:0};const messages=[];
 const manager={clients:new Map(),hasHost:()=>host,normalizeAddress:x=>x,sendTo:(ws,message)=>messages.push({ws,...message}),vcastConfig:{getAll:()=>hostConfig},vcastControl:{snapshot:()=>hostPosition}};
 const a=new Avatars(manager,{now:()=>time,interval:false});function client(role='viewer'){const ws={readyState:1,_socket:{remoteAddress:'192.0.2.'+(manager.clients.size+1)}};manager.clients.set(ws,{role});return ws;}
 const one=client(),two=client();a.setAllowed(true);for(const ws of [one,two])a.handle(ws,{action:'join'});a.players.get(one).x=.4;a.players.get(two).x=.47;
 return {a,one,two,manager,messages,client,advance(ms=50){time+=ms;a.tick();},host(value){host=value;a.refresh();},config(value){hostConfig=value;},hostPosition(value){hostPosition=value;}};
}
const attack=(f,ws,kind,extra={})=>f.a.handle(ws,{action:'attack',kind,...extra});
const player=(f,ws)=>f.a.snapshot(ws).players.find(p=>p.id===f.a.players.get(ws)?.id);
test('攻撃は配信者が許可した参加者だけで、種類・所有者・命中の申告を信用しない',()=>{
 const f=fixture();attack(f,f.one,'punch');assert.equal(player(f,f.one).attack,null);assert.equal(player(f,f.two).hit,null);
 assert.throws(()=>f.a.setCombatAllowed('true'));f.a.setCombatAllowed(true);
 attack(f,f.client(),'punch',{playerId:f.a.players.get(f.one).id});attack(f,f.client('host'),'punch');assert.equal(player(f,f.one).attack,null);
 attack(f,f.one,'laser',{hit:true,targetId:f.a.players.get(f.two).id});assert.equal(player(f,f.two).hit,null);
 f.a.players.get(f.two).x=.9;attack(f,f.one,'punch',{targetId:f.a.players.get(f.two).id,x:.9,range:1000,hit:true});assert.ok(player(f,f.one).attack);assert.equal(player(f,f.two).hit,null);
});
test('パンチは向いている方向の近い1体だけに命中し、反応と押し戻しを出す',()=>{
 const f=fixture();f.a.setCombatAllowed(true);const third=f.client();f.a.handle(third,{action:'join'});f.a.players.get(third).x=.49;
 attack(f,f.one,'punch');assert.ok(player(f,f.two).hit);assert.equal(player(f,third).hit,null);assert.equal(f.a.players.get(f.two).x,.495);assert.ok(f.a.players.get(f.two).vy>0);
 f.advance(400);assert.equal(player(f,f.one).attack,null);assert.equal(player(f,f.two).hit,null);
});
test('距離・向き・高さを判定し、キックはパンチより少し遠くへ届く',()=>{
 for(const [x,y,direction,kind,hit] of [[.54,0,1,'punch',false],[.54,0,1,'kick',true],[.34,0,1,'punch',false],[.34,0,-1,'punch',true],[.47,.5,1,'kick',false]]){
  const f=fixture();f.a.setCombatAllowed(true);Object.assign(f.a.players.get(f.two),{x,y});f.a.players.get(f.one).direction=direction;attack(f,f.one,kind);assert.equal(!!player(f,f.two).hit,hit,JSON.stringify({x,y,direction,kind}));
 }
});
test('パンチ0.6秒・キック0.9秒の待ち時間を共有し、攻撃中の向きを固定する',()=>{
 const f=fixture();f.a.setCombatAllowed(true);attack(f,f.one,'punch');const first=player(f,f.one).attack.sequence;
 attack(f,f.one,'kick',{cooldown:0});assert.equal(player(f,f.one).attack.sequence,first);f.advance(599);attack(f,f.one,'punch');assert.equal(f.a.players.get(f.one).attackSequence,first);
 f.advance(1);attack(f,f.one,'kick');assert.equal(player(f,f.one).attack.kind,'kick');
 const seq=f.a.players.get(f.one).attackSequence;f.a.handle(f.one,{action:'input',left:true,right:false,jump:false});assert.equal(player(f,f.one).attack.direction,1);assert.equal(player(f,f.one).direction,-1);
 f.advance(899);attack(f,f.one,'punch');assert.equal(f.a.players.get(f.one).attackSequence,seq);f.advance(1);attack(f,f.one,'punch');assert.ok(f.a.players.get(f.one).attackSequence>seq);
});
test('配信者画像へも命中するが、先着操作の位置や設定を変更しない',()=>{
 const f=fixture();f.a.setCombatAllowed(true);f.a.players.get(f.two).x=.95;f.config({enabled:true,avatarImage:'/images/avatar.png',position:'bottom-center'});attack(f,f.one,'kick');assert.ok(f.a.snapshot().hostHit);assert.equal(player(f,f.two).hit,null);
 f.advance(1000);f.hostPosition({enabled:true,x:.8,y:.4});Object.assign(f.a.players.get(f.one),{x:.73,y:.4,direction:1});attack(f,f.one,'punch');assert.ok(f.a.snapshot().hostHit);assert.deepEqual(f.manager.vcastControl.snapshot(),{enabled:true,x:.8,y:.4});
 f.advance(400);assert.equal(f.a.snapshot().hostHit,null);f.config({enabled:false,avatarImage:'/images/avatar.png'});f.advance(1000);attack(f,f.one,'punch');assert.equal(f.a.snapshot().hostHit,null);
});
test('停止は途中の表示も解除し、参加停止・ホスト終了でも許可をOFFへ戻す',()=>{
 const f=fixture();f.a.setCombatAllowed(true);attack(f,f.one,'punch');assert.ok(player(f,f.two).hit);f.a.setCombatAllowed(false);assert.equal(player(f,f.two).hit,null);assert.equal(player(f,f.one).attack,null);assert.equal(f.a.players.size,2);
 f.a.setCombatAllowed(true);f.a.setAllowed(false);assert.equal(f.a.combatAllowed,false);assert.equal(f.a.players.size,0);assert.throws(()=>f.a.setCombatAllowed(true));
 f.a.setAllowed(true);f.a.setCombatAllowed(true);f.host(false);assert.equal(f.a.combatAllowed,false);assert.equal(f.a.snapshot().combatEnabled,false);
});
test('画面外へ飛ばさず、攻撃の連打後でも退場は受け付ける',()=>{
 const f=fixture();f.a.setCombatAllowed(true);f.a.players.get(f.one).x=.9;f.a.players.get(f.two).x=.99;attack(f,f.one,'kick');assert.equal(f.a.players.get(f.two).x,1);
 for(let i=0;i<80;i++)f.advance();const victim=f.a.players.get(f.two);assert.ok(victim.x>=0&&victim.x<=1);assert.ok(victim.y>=0&&victim.y<=1);
 for(let i=0;i<50;i++)attack(f,f.one,'punch');f.a.handle(f.one,{action:'leave'});assert.equal(f.a.players.has(f.one),false);
});
test('攻撃許可のIPCは本体専用で、参加者・別窓からは変更できない',async()=>{
 const handlers={};let allowed=false;const server={ready:Promise.resolve(),onVcastControl(){},onListenerAvatars(){},allowListenerAvatarCombat:value=>{allowed=value;return {combatAllowed:value};}};
 registerVcastControl({ipcMain:{handle:(name,fn)=>handlers[name]=fn},getServer:()=>server,isMain:e=>e.main===true,isAppSender:e=>e.app===true,mainWindow:{getMainWindow:()=>null},overlayManager:{sendToOverlay(){}}});
 await assert.rejects(handlers['listener-avatars-combat']({app:true},true));assert.equal(allowed,false);assert.equal((await handlers['listener-avatars-combat']({main:true},true)).combatAllowed,true);
});

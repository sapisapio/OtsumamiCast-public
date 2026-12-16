const {EventEmitter}=require('events');
const WebSocket=require('ws');
const COLORS=['#e85d75','#3b82f6','#23a87e','#a56de2','#e89b32','#16a6b4','#d96bb3','#7a9840'];
const MAX_PLAYERS=24, MAX_PER_ADDRESS=3, IDLE_MS=5*60*1000;

// 仮アバターは接続ごとに1個。座標・参加番号・色はサーバーが決める。
class ListenerAvatars extends EventEmitter {
  constructor(manager,{now=Date.now,interval=true}={}){
    super();this.manager=manager;this.now=now;this.allowed=false;this.players=new Map();
    this.rates=new WeakMap();this.blocked=new WeakMap();this.nextId=1;this.lastTick=now();
    this.combatAllowed=false;this.effectSequence=0;this.hostHitUntil=0;this.hostHitSequence=0;
    this.hadHost=manager.hasHost();this.lastState='';this.lastRoster='';this.lastBroadcast=0;
    if(interval){this.timer=setInterval(()=>this.tick(),50);this.timer.unref?.();}
  }
  enabled(){return this.allowed && this.manager.hasHost();}
  address(ws){return this.manager.normalizeAddress(ws?._socket?.remoteAddress || '');}
  combatEnabled(){return this.enabled() && this.combatAllowed;}
  publicState(){
    const now=this.now();
    return {allowed:this.allowed,enabled:this.enabled(),combatAllowed:this.combatAllowed,combatEnabled:this.combatEnabled(),hostHit:this.hostHitUntil>now?{sequence:this.hostHitSequence}:null,count:this.players.size,limit:MAX_PLAYERS,
      players:[...this.players.values()].map(p=>({id:p.id,color:p.color,x:Math.round(p.x*1000)/1000,y:Math.round(p.y*1000)/1000,direction:p.direction,
        attack:p.attackUntil>now?{sequence:p.attackSequence,kind:p.attackKind,direction:p.attackDirection}:null,hit:p.hitUntil>now?{sequence:p.hitSequence}:null}))};
  }
  snapshot(ws=null,state=this.publicState()){return {...state,mineId:this.players.get(ws)?.id || null};}
  sendState(ws,notice='',state=this.publicState()){
    if(!['host','viewer'].includes(this.manager.clients.get(ws)?.role) || ws.readyState!==WebSocket.OPEN || ws.bufferedAmount>128*1024)return;
    this.manager.sendTo(ws,{type:'listener-avatars-state',state:this.snapshot(ws,state),notice});
  }
  publish(){
    const state=this.publicState(),key=JSON.stringify(state),roster=JSON.stringify([state.allowed,state.enabled,state.combatAllowed,state.combatEnabled,state.players.map(p=>p.id)]),now=this.now();
    if(key===this.lastState)return;
    const all=roster!==this.lastRoster;
    if(!all && now-this.lastBroadcast<100)return;
    this.lastState=key;this.lastRoster=roster;this.lastBroadcast=now;
    // 位置の連続配信は参加中の接続とホストに限定。待機中は人数変更だけを知らせる。
    for(const [ws,info] of this.manager.clients)if(all || this.players.has(ws) || info.role==='host')this.sendState(ws,'',state);
    this.emit('changed',this.snapshot(null,state));
  }
  setAllowed(value){if(typeof value!=='boolean')throw Error('許可の値が不正です');this.allowed=value;if(!value){this.players.clear();this.combatAllowed=false;this.clearEffects();}this.publish();return this.snapshot();}
  clear(){for(const ws of this.players.keys())this.blocked.set(ws,this.now()+10000);this.players.clear();this.hostHitUntil=0;this.publish();return this.snapshot();}
  clearEffects(){this.hostHitUntil=0;for(const p of this.players.values()){p.attackUntil=0;p.hitUntil=0;}}
  setCombatAllowed(value){
    if(typeof value!=='boolean')throw Error('許可の値が不正です');
    if(value && !this.allowed)throw Error('先に丸アバター参加を許可してください');
    this.combatAllowed=value;if(!value)this.clearEffects();this.publish();return this.snapshot();
  }
  hostTarget(){
    const config=this.manager.vcastConfig?.getAll();if(config?.enabled!==true || !config.avatarImage)return null;
    const control=this.manager.vcastControl?.snapshot();
    return control?.enabled?{x:control.x,y:control.y}:{x:config.position==='bottom-left'?0:config.position==='bottom-center'?.5:1,y:0};
  }
  attack(ws,kind){
    const p=this.players.get(ws),now=this.now();
    if(!p || !this.combatEnabled() || !['punch','kick'].includes(kind) || now<p.nextAttackAt)return;
    const kick=kind==='kick',range=kick?.16:.1;
    p.nextAttackAt=now+(kick?900:600);p.attackUntil=now+(kick?350:250);p.attackKind=kind;p.attackDirection=p.direction;p.attackSequence=++this.effectSequence;p.lastActivity=now;
    let target=null,distance=Infinity;
    const consider=(body,host=false)=>{
      const dx=body.x-p.x,dy=Math.abs(body.y-p.y);
      if(dx*p.direction<-.025 || Math.abs(dx)>range || dy>(host?.95:.24) || Math.abs(dx)>=distance)return;
      target={body,host};distance=Math.abs(dx);
    };
    for(const other of this.players.values())if(other!==p)consider(other);
    const host=this.hostTarget();if(host)consider(host,true);
    if(target){
      const sequence=++this.effectSequence;
      if(target.host){this.hostHitUntil=now+350;this.hostHitSequence=sequence;}
      else {const victim=target.body;victim.hitUntil=now+350;victim.hitSequence=sequence;victim.x=Math.max(0,Math.min(1,victim.x+p.direction*(kick?.045:.025)));victim.vy=Math.max(victim.vy,kick?1.8:1.2);}
    }
    this.publish();
  }
  disconnect(ws){this.players.delete(ws);this.refresh();}
  refresh(notify=true){
    const host=this.manager.hasHost(),now=this.now();
    if(this.hadHost && !host){this.allowed=false;this.combatAllowed=false;}
    this.hadHost=host;
    if(!this.enabled()){this.players.clear();this.hostHitUntil=0;}
    else for(const [ws,p] of this.players)if(this.manager.clients.get(ws)?.role!=='viewer' || ws.readyState!==WebSocket.OPEN || now-p.lastActivity>=IDLE_MS)this.players.delete(ws);
    if(notify)this.publish();
  }
  accept(ws,action){
    const now=this.now(),key=action==='input'?'input':'other',limit=key==='input'?40:5;
    let rate=this.rates.get(ws);if(!rate){rate={};this.rates.set(ws,rate);}
    const entry=rate[key];if(!entry || now-entry.start>=1000){rate[key]={start:now,count:1};return true;}
    return ++entry.count<=limit;
  }
  handle(ws,message){
    if(this.manager.clients.get(ws)?.role!=='viewer')return;
    const {action}=message;
    // 連打した直後でも、自分の退場はすぐに受け付ける。
    if(action==='leave'){if(this.players.delete(ws))this.publish();return;}
    if(!['join','input','state','attack'].includes(action) || !this.accept(ws,action))return;
    this.refresh();const now=this.now();
    if(action==='state'){this.sendState(ws);return;}
    if(action==='join'){
      if(!this.enabled()){this.sendState(ws,'配信者が参加を許可している間だけ遊べます');return;}
      if(this.players.has(ws)){this.sendState(ws);return;}
      if((this.blocked.get(ws)||0)>now){this.sendState(ws,'退場後は10秒待ってから参加できます');return;}
      if(this.players.size>=MAX_PLAYERS){this.sendState(ws,'参加枠がいっぱいです（24人まで）');return;}
      const address=this.address(ws);
      if(!address){this.sendState(ws,'接続情報を確認できません');return;}
      if([...this.players.keys()].filter(other=>this.address(other)===address).length>=MAX_PER_ADDRESS){this.sendState(ws,'同じ回線からの参加は3人までです');return;}
      const number=this.nextId++;
      this.players.set(ws,{id:'p'+number,color:COLORS[(number-1)%COLORS.length],x:.15+(((number-1)*.61803398875)%1)*.7,y:0,vy:0,direction:1,nextAttackAt:0,attackUntil:0,hitUntil:0,input:{left:false,right:false,jump:false},lastPacket:now,lastActivity:now});
      this.publish();return;
    }
    if(action==='attack'){this.attack(ws,message.kind);return;}
    const player=this.players.get(ws);
    if(!player || !this.enabled() || !['left','right','jump'].every(key=>typeof message[key]==='boolean'))return;
    player.lastPacket=now;
    if(message.left!==message.right)player.direction=message.left?-1:1;
    if(message.left || message.right || message.jump)player.lastActivity=now;
    if(message.jump && !player.input.jump && player.y===0)player.vy=3;
    player.input={left:message.left,right:message.right,jump:message.jump};
  }
  tick(){
    const now=this.now(),dt=Math.max(0,Math.min(.1,(now-this.lastTick)/1000));this.lastTick=now;this.refresh(false);
    for(const player of this.players.values()){
      if(now-player.lastPacket>500)player.input={left:false,right:false,jump:false};
      player.x=Math.max(0,Math.min(1,player.x+((player.input.right?1:0)-(player.input.left?1:0))*.45*dt));
      player.vy-=6*dt;player.y=Math.max(0,Math.min(1,player.y+player.vy*dt));if(player.y===0)player.vy=0;
    }
    this.publish();
  }
  close(){clearInterval(this.timer);this.players.clear();this.allowed=false;this.combatAllowed=false;this.removeAllListeners();}
}
module.exports=ListenerAvatars;
module.exports.MAX_PLAYERS=MAX_PLAYERS;

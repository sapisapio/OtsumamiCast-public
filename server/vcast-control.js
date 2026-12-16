const { EventEmitter } = require('events');
const WebSocket = require('ws');

// 操作権・位置・ジャンプはサーバーで決める。公開側から座標や管理操作は受け取らない。
class VcastControl extends EventEmitter {
  constructor(manager, {now=Date.now, interval=true}={}) {
    super();this.manager=manager;this.now=now;this.allowed=false;this.owner=null;
    this.input={left:false,right:false,jump:false};this.x=1;this.y=0;this.velocity=0;
    this.lastActivity=0;this.lastPacket=0;this.lastTick=now();this.hadHost=manager.hasHost();
    this.rates=new WeakMap();this.blocked=new WeakMap();this.lastState='';this.lastOwner=null;
    if(interval){this.timer=setInterval(()=>this.tick(),50);this.timer.unref?.();}
  }
  config(){return this.manager.vcastConfig?.getAll() || {};}
  enabled(){const c=this.config();return this.allowed && this.manager.hasHost() && c.enabled===true && !!c.avatarImage;}
  anchor(){const position=this.config().position;return position==='bottom-left'?0:position==='bottom-center'?.5:1;}
  snapshot(ws=null){return {allowed:this.allowed,enabled:this.enabled(),occupied:!!this.owner,mine:!!ws && this.owner===ws,x:Math.round(this.x*1000)/1000,y:Math.round(this.y*1000)/1000,expiresAt:this.owner?this.lastActivity+30000:0};}
  sendState(ws,notice=''){
    if(!['host','viewer'].includes(this.manager.clients.get(ws)?.role) || ws.readyState!==WebSocket.OPEN || ws.bufferedAmount>128*1024)return;
    this.manager.sendTo(ws,{type:'vcast-control-state',state:this.snapshot(ws),notice});
  }
  publish(){
    const state=this.snapshot(),key=JSON.stringify(state);
    if(key===this.lastState && this.owner===this.lastOwner)return;
    this.lastState=key;this.lastOwner=this.owner;
    for(const ws of this.manager.clients.keys())this.sendState(ws);
    this.emit('changed',state);
  }
  reset(){this.owner=null;this.input={left:false,right:false,jump:false};this.x=this.anchor();this.y=0;this.velocity=0;this.lastActivity=0;}
  setAllowed(allowed){if(typeof allowed!=='boolean')throw Error('許可の値が不正です');this.allowed=allowed;this.reset();this.publish();return this.snapshot();}
  revoke(){if(this.owner)this.blocked.set(this.owner,this.now()+10000);this.reset();this.publish();return this.snapshot();}
  disconnect(ws){if(this.owner===ws)this.reset();this.refresh();}
  refresh(notify=true){
    const host=this.manager.hasHost();
    if(this.hadHost && !host){this.allowed=false;this.reset();}
    this.hadHost=host;
    if(!this.enabled() || !this.owner)this.reset();
    if(notify)this.publish();
  }
  accept(ws,action){
    const now=this.now(),limit=action==='input'?40:5,key=action==='input'?'input':'other';
    let record=this.rates.get(ws);if(!record){record={};this.rates.set(ws,record);}
    const entry=record[key];if(!entry || now-entry.start>=1000){record[key]={start:now,count:1};return true;}
    return ++entry.count<=limit;
  }
  handle(ws,message){
    if(this.manager.clients.get(ws)?.role!=='viewer')return;
    const {action}=message;if(!['claim','release','input','state'].includes(action) || !this.accept(ws,action))return;
    this.refresh();const now=this.now();
    if(action==='state'){this.sendState(ws);return;}
    if(action==='release'){if(this.owner===ws){this.reset();this.publish();}return;}
    if(action==='claim'){
      if(!this.enabled()){this.sendState(ws,'配信者が操作を許可している間だけ参加できます');return;}
      if((this.blocked.get(ws)||0)>now){this.sendState(ws,'解除後は10秒待ってから参加できます');return;}
      if(this.owner && this.owner!==ws){this.sendState(ws,'ほかのリスナーが操作中です');return;}
      if(!this.owner){this.owner=ws;this.lastActivity=now;this.lastPacket=now;this.publish();}else this.sendState(ws);
      return;
    }
    if(this.owner!==ws || !this.enabled())return;
    if(!['left','right','jump'].every(key=>typeof message[key]==='boolean'))return;
    this.lastPacket=now;
    if(message.left || message.right || message.jump)this.lastActivity=now;
    if(message.jump && !this.input.jump && this.y===0)this.velocity=3;
    this.input={left:message.left,right:message.right,jump:message.jump};
  }
  tick(){
    const now=this.now(),dt=Math.max(0,Math.min(.1,(now-this.lastTick)/1000));this.lastTick=now;
    this.refresh(false);
    if(this.owner){
      if(!this.manager.clients.has(this.owner) || this.owner.readyState!==WebSocket.OPEN || now-this.lastActivity>=30000){this.reset();this.publish();return;}
      // 通信が途切れたときに押しっぱなしにならないよう、移動入力だけは早めに切る。
      if(now-this.lastPacket>500)this.input={left:false,right:false,jump:false};
      this.x=Math.max(0,Math.min(1,this.x+((this.input.right?1:0)-(this.input.left?1:0))*.5*dt));
      this.velocity-=6*dt;this.y=Math.max(0,Math.min(1,this.y+this.velocity*dt));
      if(this.y===0)this.velocity=0;
    }
    this.publish();
  }
  close(){clearInterval(this.timer);this.allowed=false;this.reset();this.removeAllListeners();}
}
module.exports=VcastControl;

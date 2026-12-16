const {EventEmitter}=require('events');
const sharp=require('sharp');
const { colors:COLORS, minWidth, maxWidth } = require('../public/js/drawing-pixels');
const { SharedDrawing, UNDO_LIMIT } = require('./shared-drawing');
// お絵かきスタンプは完成した画像（PNGかWebP、512×512まで）を1回だけ受け取る。表の入口の1通の上限（256KB）に収まる大きさ。
const STAMP_SIZE=512,MAX_STAMP_CHARS=250000;
const STAMP_IMAGE=/^data:image\/(png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const SHARED_WIDTH=768,SHARED_HEIGHT=512;
const MAX_WATCHERS=32;
const validWatcherLimit=value=>Number.isInteger(value)&&value>=1&&value<=MAX_WATCHERS;

class DrawingRoom extends EventEmitter {
  constructor(manager,{now=Date.now}={}){super();Object.assign(this,{manager,now,allowed:false,stampsAllowed:false,wanted:{allowed:false,stamps:false,maxWatchers:MAX_WATCHERS},version:0,epoch:1,watchers:new Set(),fullSent:new WeakMap(),fullTimes:[],rates:new Map(),global:[],stampTimes:[],nextStamp:0,hadHost:manager.hasHost(),board:new SharedDrawing(SHARED_WIDTH, SHARED_HEIGHT),gestures:new WeakMap(),encoded:null});}
  enabled(){return this.allowed&&this.manager.hasHost();}
  meta(){return {allowed:this.allowed,enabled:this.enabled(),stampsAllowed:this.stampsAllowed,wanted:{...this.wanted},width:SHARED_WIDTH,height:SHARED_HEIGHT,epoch:this.epoch,version:this.version,undoLimit:UNDO_LIMIT,watchers:this.watchers.size};}
  snapshot(){
    if (this.version && this.encoded?.version !== this.version)
      this.encoded = { version:this.version, ...this.board.snapshot() };
    return { ...this.meta(), patch:this.encoded?.patch ?? null, upper:this.encoded?.upper ?? null };
  }
  send(ws,event){if(ws.readyState===1&&!(ws.bufferedAmount>128*1024))this.manager.sendTo(ws,{type:'drawing-event',event:{...event,watching:this.watchers.has(ws)}});}
  // owner を渡すと、その人にだけ「自分の操作」の印を付ける（進むボタンの判断に使う）。
  publish(event,all=false,owner=null){for(const [ws,info] of this.manager.clients)if(['host','viewer'].includes(info.role)&&(all||this.watchers.has(ws)))this.send(ws,owner&&ws===owner?{...event,mine:true}:event);this.emit('event',event);}
  reset(){
    if (this.version) this.emit('before-reset');
    this.board = new SharedDrawing(SHARED_WIDTH, SHARED_HEIGHT);
    this.gestures = new WeakMap();
    this.encoded = null;
    this.version = 0;
    this.epoch++;
  }
  // 許可は配信者が選んだ状態を設定として覚える。配信していない間は止め、配信が始まると覚えた状態に戻す。
  remember(wanted,save=()=>{}){this.wanted={allowed:wanted?.allowed===true,stamps:wanted?.stamps===true,maxWatchers:validWatcherLimit(wanted?.maxWatchers)?wanted.maxWatchers:MAX_WATCHERS};this.saveWanted=save;this.refresh(true);}
  want(key,value){if(this.wanted[key]===value)return;this.wanted[key]=value;this.saveWanted?.({...this.wanted});}
  setAllowed(value){if(typeof value!=='boolean')throw Error('許可の値が不正です');this.want('allowed',value);if(value===this.allowed)return this.snapshot();this.allowed=value;this.reset();if(!value)this.watchers.clear();this.publish({kind:'reset',...this.meta()},true);return this.snapshot();}
  setStampsAllowed(value){if(typeof value!=='boolean')throw Error('許可の値が不正です');this.want('stamps',value);this.stampsAllowed=value;this.publish({kind:'meta',...this.meta()},true);return this.snapshot();}
  setMaxWatchers(value) {
    if(!validWatcherLimit(value))throw Error('最大入室数は1〜32人で設定してください');
    if(this.wanted.maxWatchers!==value){
      this.want('maxWatchers',value);
      this.publish({kind:'meta',...this.meta()});
    }
    return this.meta();
  }
  clear(){this.reset();this.publish({kind:'reset',...this.meta()},true);return this.snapshot();}
  refresh(restore=false){const host=this.manager.hasHost();if(this.hadHost&&!host){this.allowed=false;this.stampsAllowed=false;this.watchers.clear();this.reset();this.publish({kind:'reset',...this.meta()},true);}else if(host&&(restore||!this.hadHost)){const opened=this.allowed!==this.wanted.allowed;this.allowed=this.wanted.allowed;this.stampsAllowed=this.wanted.stamps;if(opened){this.reset();if(!this.allowed)this.watchers.clear();}this.publish({kind:opened?'reset':'meta',...this.meta()},true);}else if(host!==this.hadHost)this.publish({kind:'meta',...this.meta()},true);this.hadHost=host;}
  disconnect(ws){this.watchers.delete(ws);this.gestures.delete(ws);this.board.disconnect(ws);this.refresh();}
  rate(ws,bucket,limit,window=1000){const address=this.manager.normalizeAddress(ws?._socket?.remoteAddress||'');if(!address)return false;const now=this.now();for(const [k,r]of this.rates)if(now-r.used>60000)this.rates.delete(k);const key=address+':'+bucket,r=this.rates.get(key)||{times:[],used:now};r.times=r.times.filter(t=>now-t<window);r.used=now;this.rates.set(key,r);if(r.times.length>=limit)return false;r.times.push(now);return true;}
  validate(stroke,width=SHARED_WIDTH,height=SHARED_HEIGHT){
    if(!stroke||!COLORS.includes(stroke.color)||(!Number.isInteger(stroke.width)||stroke.width<minWidth||stroke.width>maxWidth)||!Array.isArray(stroke.points)||stroke.points.length<1||stroke.points.length>32)return null;
    const tool=stroke.tool??'pen';if(!['pen','eraser','fill'].includes(tool)||(tool==='fill'&&stroke.points.length!==1))return null;
    const points=[];for(const p of stroke.points){if(!Array.isArray(p)||p.length!==2||!p.every(Number.isInteger)||p[0]<0||p[0]>width||p[1]<0||p[1]>height)return null;points.push([p[0],p[1]]);}
    return {tool,color:stroke.color,width:stroke.width,points};
  }
  notice(ws,text){this.send(ws,{kind:'notice',text,...this.meta()});}
  sendSnapshot(ws){const now=this.now();this.fullTimes=this.fullTimes.filter(t=>now-t<1000);if(now-(this.fullSent.get(ws)??-Infinity)<1000||this.fullTimes.length>=20)return false;this.fullTimes.push(now);this.fullSent.set(ws,now);this.send(ws,{kind:'snapshot',...this.snapshot()});return true;}
  handle(ws,message){
    if(this.manager.clients.get(ws)?.role!=='viewer')return;this.refresh();
    if(message.action==='watch'){
      if(message.watch===false){this.watchers.delete(ws);return;}if(message.watch!==true||!this.rate(ws,'state',4))return;
      if(!this.enabled()){this.send(ws,{kind:'meta',...this.meta()});return;}
      if(this.watchers.has(ws)){this.send(ws,{kind:'meta',...this.meta()});return;}
      const address=this.manager.normalizeAddress(ws?._socket?.remoteAddress||'');
      if([...this.watchers].some(other=>this.manager.normalizeAddress(other?._socket?.remoteAddress||'')===address)){
        this.notice(ws,'全体お絵かきは同じ回線から1人までです。');return;
      }
      if(this.watchers.size>=this.wanted.maxWatchers){
        this.notice(ws,`全体お絵かきは満員です（${this.wanted.maxWatchers}人まで）。`);return;
      }
      this.watchers.add(ws);this.sendSnapshot(ws);return;
    }
    if(message.action==='state'){if(!this.rate(ws,'state',4))return;if(this.watchers.has(ws)&&(message.epoch!==this.epoch||message.version!==this.version))this.sendSnapshot(ws);else this.send(ws,{kind:'meta',...this.meta()});return;}
    // 個人キャンバスの完成品は共有キャンバスの購読・許可とは独立。
    if(message.action==='stamp')return this.stamp(ws,message);
    if(!this.enabled()||!this.watchers.has(ws))return;
    if(message.epoch!==this.epoch){this.notice(ws,'キャンバスが更新されました。描き直してください');return;}
    if(message.action==='undo'||message.action==='redo'){
      if (!this.rate(ws,'undo',2)) return;
      const result = message.action==='undo' ? this.board.undo(ws) : this.board.redo(ws, this.version + 1);
      if (!result) return;
      this.version++;
      this.publish({ kind:message.action, ...result, ...this.meta() }, false, ws);
      return;
    }
    if(message.action!=='stroke'||!this.rate(ws,'stroke',20))return;
    const stroke=this.validate(message.stroke);if(!stroke)return;
    const layer = message.stroke.layer ?? 1;
    if (layer !== 1 && layer !== 2) return;
    if (layer === 2) stroke.layer = layer;
    const now=this.now();this.global=this.global.filter(t=>now-t<1000);
    if(this.global.length>=80){this.notice(ws,'お絵かきが混雑しています');return;}
    if(stroke.tool==='fill'&&!this.rate(ws,'fill',2))return;
    const key=typeof message.gesture==='string'&&/^[a-zA-Z0-9-]{1,40}$/.test(message.gesture)?message.gesture:null;
    let gesture = this.gestures.get(ws);
    if (!key || gesture?.key !== key || now - gesture.time > 30000 || gesture.group.layer !== layer || gesture.group.undone) {
      this.board.forgetRedo(ws);
      gesture = { key, group:this.board.start(ws, layer), time:now };
      this.gestures.set(ws, gesture);
    }
    gesture.time = now;
    stroke.group = gesture.group.id;
    this.global.push(now);
    this.board.stroke(gesture.group, stroke, ++this.version);
    this.publish({kind:'stroke',stroke,...this.meta()},false,ws);
  }
  stamp(ws,message){
    if(!this.manager.hasHost()||!this.stampsAllowed)return null;
    const match=typeof message.image==='string'&&message.image.length<=MAX_STAMP_CHARS?STAMP_IMAGE.exec(message.image):null;
    if(!match||!this.rate(ws,'stamp',1,10000))return null;
    const now=this.now(),limit=Number(this.manager.stampConfig?.config?.maxStampBroadcastsPerMinute??120);
    this.stampTimes=this.stampTimes.filter(t=>now-t<60000);const normal=(this.manager.stampBroadcastWindow||[]).filter(t=>now-t<60000);
    if(limit<0||(limit>0&&normal.length>=limit)||now<this.nextStamp||this.stampTimes.length>=20){this.notice(ws,'スタンプが混雑または停止中です。少し待ってください');return null;}
    this.nextStamp=now+2000;this.stampTimes.push(now);if(limit>0){normal.push(now);this.manager.stampBroadcastWindow=normal;}
    return DrawingRoom.readStamp(Buffer.from(match[2],'base64')).then(png=>{
      if(!png){this.notice(ws,'絵を読み込めませんでした。描き直して送ってください');return;}
      if(!this.manager.hasHost()||!this.stampsAllowed)return;
      this.emit('stamp',{png:png.toString('base64')});this.notice(ws,'自分の絵をスタンプとして送りました');
    },()=>this.notice(ws,'絵を読み込めませんでした。描き直して送ってください'));
  }
  // 送られた画像を読み直して、512×512までの1枚の絵だけを、余計な情報を含まないPNGに作り直す。空の絵は受け取らない。
  static async readStamp(input){
    const image=sharp(input,{limitInputPixels:STAMP_SIZE*STAMP_SIZE,failOn:'error'});
    const meta=await image.metadata();
    if(!['png','webp'].includes(meta.format)||!(meta.width<=STAMP_SIZE)||!(meta.height<=STAMP_SIZE)||(meta.pages??1)>1)return null;
    const {data,info}=await image.ensureAlpha().raw().toBuffer({resolveWithObject:true});
    let visible=false;for(let i=3;i<data.length;i+=4)if(data[i]){visible=true;break;}
    if(!visible)return null;
    return sharp(data,{raw:{width:info.width,height:info.height,channels:4}}).png().toBuffer();
  }
  close(){this.watchers.clear();this.rates.clear();this.reset();this.allowed=false;this.stampsAllowed=false;this.removeAllListeners();}
}
module.exports={DrawingRoom,COLORS,MAX_STAMP_CHARS};

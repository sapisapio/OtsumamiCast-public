const {EventEmitter}=require('events');
const fs=require('fs').promises;
const {ReplyTracker,validTrackerData}=require('./reply-tracker');
const {readJsonSafe,atomicWriteJson}=require('./json-store');
const STAGES=[{xp:0,name:'たまご',icon:'🥚'},{xp:10,name:'ひな',icon:'🐣'},{xp:50,name:'こども',icon:'🐥'},{xp:200,name:'おとな',icon:'🐧'},{xp:1000,name:'伝説',icon:'🐲'}];
const integer=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
function validData(data){
  if(!data||data.version!==1||typeof data.name!=='string'||[...data.name].length>16||!data.name.trim()||!integer(data.xp,1000000000)||!['hunger','mood','energy'].every(k=>integer(data[k],100)))return false;
  return validTrackerData(data.tracker);
}
class ReplyPet extends EventEmitter {
  constructor(manager,{read=readJsonSafe,write=atomicWriteJson,now=Date.now}={}){
    super();this.manager=manager;this.read=read;this.write=write;this.now=now;this.tracker=new ReplyTracker();
    this.allowed=false;this.hadHost=manager.hasHost();this.revision=0;this.requests=new WeakMap();this.loaded=true;this.used=false;this.dirty=false;this.blocked=false;this.error='';this.saving=null;
    this.pet={name:'おつまみっこ',xp:0,hunger:80,mood:60,energy:80};this.lastAction='';
  }
  async initialize(file){
    this.file=file;this.loaded=false;
    try{
      const stat=await fs.stat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(stat?.size>8*1024*1024)throw Error('育成データの容量が上限を超えています');
      const result=await this.read(file,validData);
      if(result.corrupt&&!result.quarantined)throw Error('破損した育成データを退避できませんでした');
      if(result.found){const data=result.data;this.pet={name:data.name,xp:data.xp,hunger:data.hunger,mood:data.mood,energy:data.energy};this.used=true;
        this.tracker.restore(data.tracker);
      }else if(result.corrupt)this.error='壊れた育成データを退避し、たまごから再開しました';
    }catch(error){this.blocked=true;this.error='育成データを読み込めません。保存先を確認してください';console.error('[育成]',error);}
    finally{this.loaded=true;this.revision++;}
    return this.snapshot();
  }
  snapshot(){const index=STAGES.findLastIndex(s=>this.pet.xp>=s.xp),stage=STAGES[index],next=STAGES[index+1];
    return {allowed:this.allowed,enabled:this.allowed&&this.manager.hasHost(),revision:this.revision,...this.pet,stage:index,stageName:stage.name,nextXp:next?.xp??null,baseXp:stage.xp,lastAction:this.lastAction,limited:this.tracker.limited,error:this.error,blocked:this.blocked};
  }
  stored(){return {version:1,...this.pet,tracker:this.tracker.toJSON()};}
  send(ws,event){if(['host','viewer'].includes(this.manager.clients.get(ws)?.role)&&ws.readyState===1&&!(ws.bufferedAmount>128*1024))this.manager.sendTo(ws,{type:'reply-pet',event});}
  publish(kind='state'){const event={kind,state:this.snapshot()};for(const ws of this.manager.clients.keys())this.send(ws,event);this.emit('event',event);}
  changed(){this.revision++;this.publish();}
  markDirty(){if(!this.used||this.blocked)return;this.dirty=true;if(this.file&&!this.timer)this.timer=setTimeout(()=>{this.timer=null;this.flush().catch(error=>console.error('[育成保存]',error));},500);}
  async flush(){
    clearTimeout(this.timer);this.timer=null;
    if(this.saving){await this.saving;return this.flush();}
    if(!this.dirty||!this.file||this.blocked)return;
    const data=this.stored();this.dirty=false;
    this.saving=this.write(this.file,data).then(()=>{if(this.error){this.error='';this.changed();}}).catch(error=>{this.dirty=true;this.allowed=false;this.error='育成の保存に失敗しました。保存先を確認して再試行してください';this.changed();throw error;}).finally(()=>{this.saving=null;});
    await this.saving;if(this.dirty)return this.flush();
  }
  setAllowed(value){if(typeof value!=='boolean')throw Error('許可の値が不正です');if(value&&(!this.loaded||this.blocked))throw Error(this.error||'育成データの準備中です');if(value===this.allowed)return this.snapshot();this.allowed=value;if(value){this.used=true;this.markDirty();}this.changed();return this.snapshot();}
  setName(value){if(this.blocked)throw Error(this.error);if(typeof value!=='string'||!value.trim()||[...value.trim()].length>16||/[\x00-\x1f]/.test(value))throw Error('名前は1〜16文字で入力してください');this.pet.name=value.trim();this.used=true;this.markDirty();this.changed();return this.snapshot();}
  refresh(){const host=this.manager.hasHost();if(this.hadHost&&!host){this.allowed=false;this.changed();}else if(host!==this.hadHost)this.changed();this.hadHost=host;}
  observe({info,responses,baseline=false}={}){
    this.refresh();if(!this.loaded||this.blocked||!info||!Array.isArray(responses))return;
    const before=this.tracker.revision,wasLimited=this.tracker.limited;let added=0;
    for(const res of responses){
      if(!this.tracker.accept(info,res,baseline)||!this.allowed||!this.manager.hasHost()||res.deleted===true)continue;
      const p=this.pet;p.xp=Math.min(1000000000,p.xp+1);p.hunger=Math.max(0,p.hunger-1);p.energy=Math.max(0,p.energy-1);if(p.xp%5===0)p.mood=Math.max(0,p.mood-1);
      const command=/^!(ごはん|あそぶ|なでる)(?:\s|$)/u.exec(typeof res.body==='string'?res.body.slice(0,200).trim():'')?.[1];
      if(command==='ごはん'){p.hunger=Math.min(100,p.hunger+25);p.mood=Math.min(100,p.mood+3);}
      if(command==='あそぶ'){p.mood=Math.min(100,p.mood+25);p.energy=Math.max(0,p.energy-5);}
      if(command==='なでる'){p.energy=Math.min(100,p.energy+20);p.mood=Math.min(100,p.mood+10);}
      this.lastAction=command||'レスで成長';added++;
    }
    if(this.tracker.revision!==before||added)this.markDirty();
    if(added){this.revision++;this.publish('change');}else if(wasLimited!==this.tracker.limited)this.changed();
  }
  handle(ws,message){if(message.action!=='state'||this.manager.clients.get(ws)?.role!=='viewer')return;const now=this.now();if(now-(this.requests.get(ws)??-Infinity)<1000)return;this.requests.set(ws,now);this.send(ws,{kind:'state',state:this.snapshot()});}
  close(){clearTimeout(this.timer);this.timer=null;this.allowed=false;this.removeAllListeners();}
}
module.exports={ReplyPet,STAGES,validData};

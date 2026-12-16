// お試し機能のオン・オフ（管理タブの「お試し機能」）。すべて初期オフ
// settings\trial-features.json に保存する。どれかをオンにするまでファイルは作らない。
const {readJsonSafe,atomicWriteJson}=require('./json-store');

// 名前と画面に出す名前。ここに足すと管理タブに並ぶ
const TRIAL_FEATURES=[{id:'poll',name:'アンケート'},{id:'expedition',name:'おつまみ遠征隊'},{id:'notice',name:'休憩・お知らせ'}];
const IDS=new Set(TRIAL_FEATURES.map(f=>f.id));
// 一旦見送り（2026-12-06 ユーザー判断）：見送り中のお試し機能は止めて、設定タブにも並べない。
// 保存済みの「オン」も読み込みで無視する（ファイルは書き換えない）。戻す時はこの一覧から外す。
const SHELVED=['poll','expedition','notice'];

class TrialFeatures {
  constructor({read=readJsonSafe,write=atomicWriteJson,shelved=SHELVED}={}){this.read=read;this.write=write;this.file=null;this.legacyTopicsEnabled=false;this.shelved=new Set(shelved);this.values=Object.fromEntries(TRIAL_FEATURES.map(f=>[f.id,false]));this.listeners=new Set();}
  async initialize(file){
    this.file=file;
    const result=await this.read(file,data=>!!data&&typeof data==='object'&&!Array.isArray(data));
    if(result.corrupt)console.error('[お試し機能] 設定が壊れていたので退避し、すべてオフにしました');
    this.legacyTopicsEnabled=result.found&&result.data.topics===true;
    if(result.found)for(const id of IDS)this.values[id]=!this.shelved.has(id)&&result.data[id]===true;
  }
  list(){return TRIAL_FEATURES.filter(f=>!this.shelved.has(f.id)).map(f=>({...f,enabled:this.values[f.id]}));}
  isEnabled(id){return !this.shelved.has(id)&&this.values[id]===true;}
  async set(id,value){
    if(!IDS.has(id)||this.shelved.has(id))throw Error('知らないお試し機能です');
    if(typeof value!=='boolean')throw Error('値が不正です');
    if(this.values[id]===value)return this.list();
    const next={...this.values,[id]:value};
    if(this.file)await this.write(this.file,next);
    this.values=next;for(const fn of this.listeners)fn(id,value);
    return this.list();
  }
  onChange(fn){this.listeners.add(fn);return ()=>this.listeners.delete(fn);}
}
module.exports={TrialFeatures,TRIAL_FEATURES};

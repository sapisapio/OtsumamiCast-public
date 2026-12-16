// 話題の抽選と投稿受付。投稿は配信者が選んだときだけ現在の話題になる。
const {EventEmitter}=require('events');
const crypto=require('crypto');
const {isIP}=require('node:net');
const fs=require('fs').promises;
const {readJsonSafe,atomicWriteJson}=require('./json-store');
const {CATEGORIES}=require('./topic-list');

const LIMITS={custom:500,text:60,hidden:1000,recent:200,submissions:100,submitInterval:5000,fileBytes:1024*1024};
const CUSTOM={id:'custom',name:'自分で足した話題'};
const LISTENER={id:'listener',name:'リスナーからの話題'};
const BUILTIN=new Map();
for(const c of CATEGORIES)c.topics.forEach((text,i)=>BUILTIN.set(`${c.id}:${i}`,{id:`${c.id}:${i}`,text,category:c.id}));
const CATEGORY_IDS=new Set([...CATEGORIES.map(c=>c.id),CUSTOM.id]);
const categoryName=id=>id===LISTENER.id?LISTENER.name:id===CUSTOM.id?CUSTOM.name:CATEGORIES.find(c=>c.id===id)?.name||'';
const cleanText=s=>typeof s==='string'&&s.trim()!==''&&[...s.trim()].length<=LIMITS.text&&!/[\x00-\x1f\x7f]/.test(s)?s.trim():null;
const isId=s=>typeof s==='string'&&s.length<=40;

function validData(d){
  if(!d||d.version!==1||typeof d.showOnStream!=='boolean'||(d.avoidRepeats!==undefined&&typeof d.avoidRepeats!=='boolean')||(d.accepting!==undefined&&typeof d.accepting!=='boolean'))return false;
  const arr=(a,max,each)=>Array.isArray(a)&&a.length<=max&&a.every(each);
  if(!arr(d.offCategories,CATEGORY_IDS.size,id=>CATEGORY_IDS.has(id)))return false;
  if(!arr(d.custom,LIMITS.custom,t=>t&&/^c[a-f0-9]{12}$/.test(t.id)&&cleanText(t.text)===t.text))return false;
  if(!arr(d.hidden,LIMITS.hidden,id=>BUILTIN.has(id)))return false;
  if(!arr(d.recent,LIMITS.recent,isId))return false;
  return d.current===null||(!!d.current&&isId(d.current.id)&&cleanText(d.current.text)===d.current.text&&CATEGORY_IDS.has(d.current.category)&&Number.isSafeInteger(d.current.at));
}

class TopicGacha extends EventEmitter {
  constructor(manager,{read=readJsonSafe,write=atomicWriteJson,now=Date.now,random=max=>crypto.randomInt(max)}={}){
    super();this.manager=manager;this.read=read;this.write=write;this.now=now;this.random=random;
    this.enabled=false;this.showOnStream=false;this.avoidRepeats=true;this.drawn=new Set();
    this.hosting=manager.hasHost();this.accepting=false;this.submissions=new Map();this.submitTimes=new Map();this.off=new Set();this.custom=[];this.hidden=new Set();this.recent=[];this.current=null;
    this.revision=0;this.file=null;this.loaded=true;this.used=false;this.blocked=false;this.error='';this.saving=null;this.requests=new WeakMap();
  }
  async initialize(file){
    this.file=file;this.loaded=false;
    try{
      const stat=await fs.stat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(stat?.size>LIMITS.fileBytes)throw Error('話題のデータの容量が上限を超えています');
      const result=await this.read(file,validData);
      if(result.corrupt&&!result.quarantined)throw Error('壊れた話題のデータを退避できませんでした');
      if(result.found){const d=result.data;this.showOnStream=d.showOnStream;this.accepting=d.accepting??false;this.avoidRepeats=d.avoidRepeats??true;this.off=new Set(d.offCategories);this.custom=d.custom;this.hidden=new Set(d.hidden);this.recent=d.recent;this.current=d.current;this.used=true;}
      else if(result.corrupt)this.error='壊れた話題のデータを退避しました';
    }catch(error){this.blocked=true;this.error='話題のデータを読み込めません。保存先を確認してください';console.error('[話題]',error);}
    finally{this.loaded=true;this.revision++;}
  }
  setEnabled(value){if(typeof value!=='boolean')throw Error('値が不正です');if(value===this.enabled)return;this.enabled=value;this.changed();}

  refreshHosting() {
    const hosting = this.manager.hasHost();
    if (this.hosting === hosting) return;
    this.hosting = hosting;
    this.changed();
  }

  /** 今出せる話題（オフのカテゴリと、もう出さないことにしたものを除く） */
  pool(){
    const list=[];
    for(const t of BUILTIN.values())if(!this.off.has(t.category)&&!this.hidden.has(t.id))list.push(t);
    return list;
  }
  available() {
    const pool = this.pool();
    return this.avoidRepeats ? pool.filter(topic => !this.drawn.has(topic.id)) : pool;
  }

  hostSnapshot(){
    const pool=this.pool();
    const categories=CATEGORIES.map(c=>({id:c.id,name:c.name,count:c.topics.length,on:!this.off.has(c.id)}));
    return {enabled:this.enabled,revision:this.revision,error:this.error,blocked:this.blocked,showOnStream:this.showOnStream,limits:{text:LIMITS.text,custom:LIMITS.custom},
      current:this.current?{text:this.current.text,category:categoryName(this.current.category),at:this.current.at,canHide:BUILTIN.has(this.current.id)}:null,
      categories,hiddenCount:this.hidden.size,poolSize:pool.length,
      avoidRepeats:this.avoidRepeats,remaining:this.available().length,drawnCount:this.drawn.size,
      accepting:this.accepting,submissions:[...this.submissions.values()].map(({id,text})=>({id,text}))};
  }
  publicSnapshot({stream=false}={}){
    const state={enabled:false,revision:this.revision};
    if(!stream)state.accepting=this.enabled&&this.hosting&&this.loaded&&!this.blocked&&this.accepting;
    if(!this.enabled||!this.current||(stream&&!this.showOnStream))return state;
    return {...state,enabled:true,topic:{text:this.current.text,category:categoryName(this.current.category)}};
  }
  send(ws){if(this.manager.clients.get(ws)?.role!=='viewer'||ws.readyState!==1||ws.bufferedAmount>128*1024)return;this.manager.sendTo(ws,{type:'topic-gacha',state:this.publicSnapshot()});}
  changed(){this.revision++;for(const ws of this.manager.clients.keys())this.send(ws);this.emit('event',{host:this.hostSnapshot(),stream:this.publicSnapshot({stream:true})});}
  ready(){if(!this.loaded)throw Error('話題を準備中です');if(this.blocked)throw Error(this.error);if(!this.enabled)throw Error('話題タブのスイッチを有効にしてください');}
  async apply(fn){this.ready();fn();this.used=true;this.changed();await this.save();return this.hostSnapshot();}

  /** 重複しない設定では、引き切った時点で履歴をリセットするまで止める。 */
  draw(){return this.apply(()=>{
    const list=this.available();
    if(!list.length){
      if(!this.pool().length)throw Error('出せる話題がありません。カテゴリを選んでください');
      throw Error('選択中の話題をすべて引きました。履歴をリセットするとまた引けます');
    }
    const pick=list[this.random(list.length)];
    this.current={id:pick.id,text:pick.text,category:pick.category,at:this.now()};
    this.drawn.add(pick.id);
  });}
  clear(){return this.apply(()=>{this.current=null;});}
  setAvoidRepeats(value) {
    if(typeof value!=='boolean')throw Error('値が不正です');
    return this.apply(()=>{this.avoidRepeats=value;});
  }
  resetDrawn() {
    this.ready();
    this.drawn.clear();
    this.changed();
    return this.hostSnapshot();
  }
  async setAccepting(value) {
    this.ready();
    if(typeof value!=='boolean')throw Error('値が不正です');
    const previous=this.accepting;
    try {
      return await this.apply(()=>{this.accepting=value;});
    } catch(error) {
      if(this.accepting===value){this.accepting=previous;this.changed();}
      throw error;
    }
  }
  resolveSubmission(id, use) {
    this.ready();
    const entry=this.submissions.get(id);
    if(!entry)return this.hostSnapshot();
    this.submissions.delete(id);
    if(use)this.current={id:entry.id,text:entry.text,category:LISTENER.id,at:this.now()};
    this.changed();
    return this.hostSnapshot();
  }
  submissionIp(id) {
    this.ready();
    return this.submissions.get(id)?.ip??null;
  }

  receiveSubmission(ws, text) {
    const reply=(ok,message)=>this.manager.sendTo(ws,{type:'topic-gacha-result',ok,message});
    if(!this.enabled||!this.hosting||!this.loaded||this.blocked||!this.accepting)return reply(false,'いまは話題を受け付けていません');
    const address=this.manager.normalizeAddress(ws._socket?.remoteAddress||'');
    if(!isIP(address))return reply(false,'投稿元を確認できませんでした');
    const now=this.now();
    for(const [key,until] of this.submitTimes)if(until<=now)this.submitTimes.delete(key);
    if(this.submitTimes.has(address)||this.submitTimes.size>=1024)return reply(false,'少し待ってから送ってください');
    this.submitTimes.set(address,now+LIMITS.submitInterval);
    const clean=cleanText(text);
    if(!clean)return reply(false,`話題は1〜${LIMITS.text}文字で入力してください`);
    if(this.submissions.size>=LIMITS.submissions)return reply(false,'届いた話題がいっぱいです。少し待ってください');
    const id=crypto.randomUUID();
    this.submissions.set(id,{id,text:clean,ip:address});
    this.revision++;
    this.emit('event',{host:this.hostSnapshot()});
    return reply(true,'話題を送りました');
  }
  async setShowOnStream(value){if(typeof value!=='boolean')throw Error('値が不正です');return this.apply(()=>{this.showOnStream=value;});}
  async setCategory(id,on){if(!CATEGORY_IDS.has(id)||typeof on!=='boolean')throw Error('カテゴリが不正です');return this.apply(()=>{if(on)this.off.delete(id);else this.off.add(id);});}
  /** 組み込みの話題を今後の抽選から外す。 */
  hideCurrent(){return this.apply(()=>{
    const c=this.current;if(!c)throw Error('話題が出ていません');
    if(!BUILTIN.has(c.id))throw Error('抽選で出た話題だけを候補から外せます');
    this.hidden.add(c.id);
    this.current=null;
  });}
  restoreHidden(){return this.apply(()=>{this.hidden.clear();});}
  handle(ws,message){
    if(this.manager.clients.get(ws)?.role!=='viewer'||ws.readyState!==1||ws.bufferedAmount>128*1024)return;
    if(message?.action==='submit')return this.receiveSubmission(ws,message.text);
    if(message?.action!=='state')return;
    const now=this.now();
    if(now-(this.requests.get(ws)??-Infinity)<1000)return;
    this.requests.set(ws,now);
    this.send(ws);
  }
  stored(){return {version:1,showOnStream:this.showOnStream,accepting:this.accepting,offCategories:[...this.off],custom:this.custom,hidden:[...this.hidden],recent:this.recent,avoidRepeats:this.avoidRepeats,current:this.current?.category===LISTENER.id?null:this.current};}
  async save(){
    if(this.saving){await this.saving;return this.save();}
    if(!this.used||!this.file||this.blocked)return;
    this.saving=this.write(this.file,this.stored()).then(()=>{if(this.error){this.error='';this.changed();}})
      .catch(error=>{this.error='話題の保存に失敗しました。保存先を確認してください';this.changed();throw error;})
      .finally(()=>{this.saving=null;});
    await this.saving;
  }
  shutdown(){this.removeAllListeners();}
}
module.exports={TopicGacha,LIMITS,validData,BUILTIN};

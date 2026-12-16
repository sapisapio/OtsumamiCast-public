// 投票。受付期間と票を保存し、配信の有無に関わらずサーバー稼働中に受け付ける。
// 配信者が質問と選択肢（2〜8個）を出し、リスナーは1回線につき最初の1票。
// アンケートと票は保存し、アプリを閉じても配信をまたいでも続く。
// 票の持ち主は回線（IP）から作った印（秘密の鍵付きのハッシュ）で見分け、生の IP は残さない。
const {EventEmitter}=require('events');
const crypto=require('crypto');
const fs=require('fs').promises;
const {readJsonSafe,atomicWriteJson}=require('./json-store');

const LIMITS={question:100,option:40,minOptions:2,maxOptions:8,history:30,voters:10000,presets:20,fileBytes:4*1024*1024};
const RESULTS=['always','closed'];// 投票中も見せる／締め切るまで隠す
const chars=s=>[...s].length;
const isText=(s,max)=>typeof s==='string'&&s.trim()!==''&&chars(s.trim())<=max&&!/[\x00-\x1f\x7f]/.test(s);
const isTime=n=>Number.isSafeInteger(n)&&n>0&&Number.isFinite(new Date(n).getTime());

/** 配信者が出すアンケートの中身を確かめて整える。だめなら理由を投げる */
function cleanDraft(input,now){
  if(!input||typeof input!=='object')throw Error('アンケートの内容が不正です');
  if(!isText(input.question,LIMITS.question))throw Error(`質問は1〜${LIMITS.question}文字で入力してください`);
  if(!Array.isArray(input.options))throw Error('選択肢が不正です');
  const options=input.options.filter(o=>typeof o==='string'&&o.trim()!=='').map(o=>o.trim());
  if(options.length<LIMITS.minOptions||options.length>LIMITS.maxOptions)throw Error(`選択肢は${LIMITS.minOptions}〜${LIMITS.maxOptions}個にしてください`);
  if(!options.every(o=>isText(o,LIMITS.option)))throw Error(`選択肢は1つ${LIMITS.option}文字までです`);
  if(new Set(options).size!==options.length)throw Error('同じ選択肢が2つあります');
  let closesAt=null;
  if(input.closesAt!==null&&input.closesAt!==undefined){
    if(!isTime(input.closesAt)||input.closesAt<=now)throw Error('締め切りは今より後の日時にしてください');
    closesAt=input.closesAt;
  }
  return {question:input.question.trim(),options,closesAt,showOnStream:input.showOnStream===true,showResults:RESULTS.includes(input.showResults)?input.showResults:'always', ...(typeof input.showStreamResults==='boolean'?{showStreamResults:input.showStreamResults}:{})};
}

function validPollShape(p,withVotes){
  if(!p||typeof p!=='object'||typeof p.id!=='string'||!/^[a-f0-9]{16}$/.test(p.id)||!isText(p.question,LIMITS.question)||!Array.isArray(p.options)||p.options.length<LIMITS.minOptions||p.options.length>LIMITS.maxOptions||!p.options.every(o=>isText(o,LIMITS.option))||!isTime(p.createdAt))return false;
  if(withVotes){
    if(!(p.closesAt===null||isTime(p.closesAt))||typeof p.showOnStream!=='boolean'||!RESULTS.includes(p.showResults)||!(p.closedAt===null||isTime(p.closedAt)))return false;
    if(p.showStreamResults!==undefined&&typeof p.showStreamResults!=='boolean')return false;
    if(!p.votes||typeof p.votes!=='object'||Array.isArray(p.votes))return false;
    const entries=Object.entries(p.votes);if(entries.length>LIMITS.voters)return false;
    return entries.every(([k,v])=>/^[a-f0-9]{32}$/.test(k)&&Number.isInteger(v)&&v>=0&&v<p.options.length);
  }
  return isTime(p.closedAt)&&Array.isArray(p.counts)&&p.counts.length===p.options.length&&p.counts.every(n=>Number.isInteger(n)&&n>=0&&n<=LIMITS.voters);
}
function validPreset(p){
  return !!p&&isText(p.question,LIMITS.question)&&Array.isArray(p.options)&&p.options.length>=LIMITS.minOptions&&p.options.length<=LIMITS.maxOptions&&p.options.every(o=>isText(o,LIMITS.option))&&new Set(p.options).size===p.options.length;
}
function validData(data){
  return !!data&&data.version===1&&typeof data.secret==='string'&&/^[a-f0-9]{64}$/.test(data.secret)&&(data.current===null||validPollShape(data.current,true))&&Array.isArray(data.history)&&data.history.length<=LIMITS.history&&data.history.every(p=>validPollShape(p,false))&&(data.presets===undefined||Array.isArray(data.presets)&&data.presets.length<=LIMITS.presets&&data.presets.every(validPreset));
}

class ListenerPoll extends EventEmitter {
  constructor(manager,{read=readJsonSafe,write=atomicWriteJson,now=Date.now}={}){
    super();this.manager=manager;this.read=read;this.write=write;this.now=now;
    this.enabled=false;this.current=null;this.votes=new Map();this.totals=[];this.history=[];this.legacyPresets=undefined;this.secret=crypto.randomBytes(32).toString('hex');
    this.revision=0;this.file=null;this.loaded=true;this.used=false;this.blocked=false;this.error='';this.saving=null;this.dirty=false;
    this.requests=new WeakMap();this.voteTimes=new WeakMap();this.publishTimer=null;this.closeTimer=null;
  }
  async initialize(file){
    this.file=file;this.loaded=false;
    try{
      const stat=await fs.stat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(stat?.size>LIMITS.fileBytes)throw Error('アンケートのデータの容量が上限を超えています');
      const result=await this.read(file,validData);
      if(result.corrupt&&!result.quarantined)throw Error('壊れたアンケートのデータを退避できませんでした');
      if(result.found){
        const d=result.data;this.secret=d.secret;this.history=d.history;this.legacyPresets=d.presets;this.used=true;
        if(d.current){const {votes,...poll}=d.current;this.current=poll;this.votes=new Map(Object.entries(votes));
          this.totals=poll.options.map(()=>0);
          for(const option of this.votes.values())this.totals[option]++;}
      }else if(result.corrupt)this.error='壊れたアンケートのデータを退避しました';
    }catch(error){this.blocked=true;this.error='アンケートのデータを読み込めません。保存先を確認してください';console.error('[アンケート]',error);}
    finally{this.loaded=true;this.revision++;this.scheduleClose();}
  }
  /** 機能のオン・オフ（管理タブのお試し機能）。オフでもデータは残す */
  setEnabled(value){if(typeof value!=='boolean')throw Error('値が不正です');if(value===this.enabled)return;this.enabled=value;this.changed();}

  counts(){return this.totals.slice();}
  isOpen(){return !!this.current&&this.current.closedAt===null;}
  /** 配信者の画面用（全部） */
  hostSnapshot(){
    const p=this.current;
    return {enabled:this.enabled,revision:this.revision,error:this.error,blocked:this.blocked,limits:{question:LIMITS.question,option:LIMITS.option,maxOptions:LIMITS.maxOptions},
      current:p?{...p,counts:this.counts(),total:this.votes.size}:null,history:this.history.map(h=>({...h}))};
  }
  /** リスナー画面・配信の画面用。結果を隠す設定なら数を渡さない。自分の票は voter で渡す */
  publicSnapshot({voter=null,stream=false}={}){
    const p=this.current;
    if(!this.enabled||!p||(stream&&!p.showOnStream))return {enabled:false,revision:this.revision};
    const visible=p.closedAt!==null||(stream?(p.showStreamResults??(p.showResults==='always')):p.showResults==='always');
    const mine=voter&&this.votes.has(voter)?this.votes.get(voter):null;
    return {enabled:true,revision:this.revision,poll:{id:p.id,question:p.question,options:p.options.slice(),closesAt:p.closesAt,closed:p.closedAt!==null,counts:visible?this.counts():null,total:visible?this.votes.size:null,myVote:mine}};
  }
  voterOf(ws){const ip=this.manager.getClientIp?.(ws)||'';return ip?crypto.createHmac('sha256',this.secret).update(ip).digest('hex').slice(0,32):null;}
  send(ws){
    const role=this.manager.clients.get(ws)?.role;
    if(!['viewer','poll-viewer'].includes(role)||ws.readyState!==1||ws.bufferedAmount>128*1024)return;
    this.manager.sendTo(ws,{type:'listener-poll',state:this.publicSnapshot({voter:this.voterOf(ws)})});
  }
  publishNow(){
    clearTimeout(this.publishTimer);this.publishTimer=null;
    for(const ws of this.manager.clients.keys())this.send(ws);
    this.emit('event',{host:this.hostSnapshot(),stream:this.publicSnapshot({stream:true})});
  }
  /** 票が続けて来ても、知らせは0.5秒に1回にまとめる */
  publishSoon(){if(!this.publishTimer)this.publishTimer=setTimeout(()=>this.publishNow(),500);}
  changed(){this.revision++;this.publishNow();}

  ready(){if(!this.loaded)throw Error('アンケートの準備中です');if(this.blocked)throw Error(this.error);if(!this.enabled)throw Error('投票の受付を利用できません');}
  async start(input){
    this.ready();if(this.isOpen())throw Error('開いているアンケートを締め切ってから出してください');
    const draft=cleanDraft(input,this.now());
    this.archiveCurrent();
    this.current={id:crypto.randomBytes(8).toString('hex'),...draft,createdAt:this.now(),closedAt:null};this.votes=new Map();this.totals=draft.options.map(()=>0);
    this.used=true;this.error='';this.changed();this.scheduleClose();await this.save();return this.hostSnapshot();
  }
  async close(){this.ready();if(!this.isOpen())throw Error('開いているアンケートはありません');this.closeNow();await this.save();return this.hostSnapshot();}
  closeNow(){if(!this.isOpen())return;this.current.closedAt=this.now();clearTimeout(this.closeTimer);this.closeTimer=null;this.changed();this.markDirty();}
  /** 締め切ったものを過去の結果へ移し、表から下ろす */
  async clearCurrent(){this.ready();if(!this.current)return this.hostSnapshot();if(this.isOpen())throw Error('締め切ってから下ろしてください');this.archiveCurrent();this.changed();await this.save();return this.hostSnapshot();}
  archiveCurrent(){
    const p=this.current;if(!p||p.closedAt===null)return;
    this.history.unshift({id:p.id,question:p.question,options:p.options.slice(),counts:this.counts(),createdAt:p.createdAt,closedAt:p.closedAt});
    this.history=this.history.slice(0,LIMITS.history);this.current=null;this.votes=new Map();this.totals=[];this.markDirty();
  }
  async deleteHistory(id){this.ready();const before=this.history.length;this.history=this.history.filter(h=>h.id!==id);if(this.history.length!==before){this.changed();await this.save();}return this.hostSnapshot();}
  async setStream(show){
    this.ready();
    if(!this.current||typeof show!=='boolean')throw Error('表示する投票がありません');
    this.current.showOnStream=show;this.changed();await this.save();return this.hostSnapshot();
  }
  async setStreamResults(show){
    this.ready();
    if(!this.isOpen()||typeof show!=='boolean')throw Error('受付中の投票がありません');
    this.current.showStreamResults=show;this.changed();await this.save();return this.hostSnapshot();
  }
  scheduleClose(){
    clearTimeout(this.closeTimer);this.closeTimer=null;
    if(!this.isOpen()||this.current.closesAt===null)return;
    const wait=this.current.closesAt-this.now();
    if(wait<=0){this.closeNow();return;}
    this.closeTimer=setTimeout(()=>this.scheduleClose(),Math.min(wait,3600000));this.closeTimer.unref?.();
  }
  /** リスナーからの送信。状態の取り直しと投票だけ */
  handle(ws,message){
    if(!['viewer','poll-viewer'].includes(this.manager.clients.get(ws)?.role)||!message||typeof message!=='object')return;
    const now=this.now();
    if(message.action==='state'){if(now-(this.requests.get(ws)??-Infinity)<1000)return;this.requests.set(ws,now);this.send(ws);return;}
    if(message.action!=='vote'||!this.enabled||!this.loaded||this.blocked)return;
    if(now-(this.voteTimes.get(ws)??-Infinity)<1000)return;this.voteTimes.set(ws,now);
    const p=this.current;
    if(this.current?.closesAt!==null&&this.isOpen()&&this.current.closesAt<=now)this.closeNow();
    if(!this.isOpen()||message.pollId!==p.id||!Number.isInteger(message.option)||message.option<0||message.option>=p.options.length)return;
    const voter=this.voterOf(ws);if(!voter)return;
    if(this.votes.has(voter)){this.send(ws);return;}
    if(this.votes.size>=LIMITS.voters)return;
    this.votes.set(voter,message.option);this.totals[message.option]++;this.revision++;this.markDirty();
    this.send(ws);this.publishSoon();
  }
  stored(){
    const p=this.current;
    return {version:1,secret:this.secret,current:p?{...p,votes:Object.fromEntries(this.votes)}:null,history:this.history,...(this.legacyPresets===undefined?{}:{presets:this.legacyPresets})};
  }
  markDirty(){if(!this.used||this.blocked||!this.file)return;this.dirty=true;if(!this.saveTimer)this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.save().catch(error=>console.error('[アンケート保存]',error));},500);}
  async save(){
    clearTimeout(this.saveTimer);this.saveTimer=null;
    if(this.saving){await this.saving;return this.save();}
    if(!this.used||!this.file||this.blocked)return;
    this.dirty=false;
    this.saving=this.write(this.file,this.stored()).then(()=>{if(this.error){this.error='';this.changed();}})
      .catch(error=>{this.dirty=true;this.error='アンケートの保存に失敗しました。保存先を確認してください';this.changed();throw error;})
      .finally(()=>{this.saving=null;});
    await this.saving;if(this.dirty)return this.save();
  }
  shutdown(){clearTimeout(this.publishTimer);clearTimeout(this.closeTimer);this.publishTimer=null;this.closeTimer=null;this.removeAllListeners();}
}

module.exports={ListenerPoll,LIMITS,cleanDraft,validData};

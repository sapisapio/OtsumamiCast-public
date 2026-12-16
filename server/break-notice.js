// 休憩・お知らせの表示（お試し機能）。配信者が決めた文言を、配信の画面とリスナー画面に出す
// 「あと○分」の数え下ろし付き。出すのも消すのも本体だけ。リスナーからは見るだけ
// 出している最中のお知らせは保存しない（アプリを閉じれば消える）。よく使う文言と「配信の画面に出す」だけ保存する
const {EventEmitter}=require('events');
const fs=require('fs').promises;
const {readJsonSafe,atomicWriteJson}=require('./json-store');

const LIMITS={text:40,presets:8,minutes:180,fileBytes:64*1024};
const DEFAULT_PRESETS=['休憩中','まもなく再開','ちょっと離席中'];
const cleanText=s=>typeof s==='string'&&s.trim()!==''&&[...s.trim()].length<=LIMITS.text&&!/[\x00-\x1f\x7f]/.test(s)?s.trim():null;

function validData(d){
  if(!d||d.version!==1||typeof d.showOnStream!=='boolean')return false;
  return Array.isArray(d.presets)&&d.presets.length<=LIMITS.presets&&d.presets.every(t=>cleanText(t)===t)&&new Set(d.presets).size===d.presets.length;
}

class BreakNotice extends EventEmitter {
  constructor(manager,{read=readJsonSafe,write=atomicWriteJson,now=Date.now}={}){
    super();this.manager=manager;this.read=read;this.write=write;this.now=now;
    this.enabled=false;this.showOnStream=true;this.presets=[...DEFAULT_PRESETS];this.current=null;
    this.revision=0;this.file=null;this.loaded=true;this.used=false;this.blocked=false;this.error='';this.saving=null;this.requests=new WeakMap();this.timer=null;
  }
  async initialize(file){
    this.file=file;this.loaded=false;
    try{
      const stat=await fs.stat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(stat?.size>LIMITS.fileBytes)throw Error('お知らせのデータの容量が上限を超えています');
      const result=await this.read(file,validData);
      if(result.corrupt&&!result.quarantined)throw Error('壊れたお知らせのデータを退避できませんでした');
      if(result.found){this.showOnStream=result.data.showOnStream;this.presets=result.data.presets;this.used=true;}
      else if(result.corrupt)this.error='壊れたお知らせのデータを退避しました';
    }catch(error){this.blocked=true;this.error='お知らせのデータを読み込めません。保存先を確認してください';console.error('[お知らせ]',error);}
    finally{this.loaded=true;this.revision++;}
  }
  /** オフにしたら出しているお知らせも下ろす（オンに戻しても勝手に出ない） */
  setEnabled(value){if(typeof value!=='boolean')throw Error('値が不正です');if(value===this.enabled)return;this.enabled=value;if(!value)this.current=null;this.schedule();this.changed();}

  /** 残り時間（ミリ秒）。時刻の合わない機械でも数え下ろせるよう、終わる時刻ではなく残りを渡す */
  remaining(){return this.current?.endsAt==null?null:Math.max(0,this.current.endsAt-this.now());}
  hostSnapshot(){
    return {enabled:this.enabled,revision:this.revision,error:this.error,blocked:this.blocked,showOnStream:this.showOnStream,presets:[...this.presets],limits:{...LIMITS},
      current:this.current?{text:this.current.text,remaining:this.remaining(),minutes:this.current.minutes}:null};
  }
  publicSnapshot({stream=false}={}){
    if(!this.enabled||!this.current||(stream&&!this.showOnStream))return {enabled:false,revision:this.revision};
    return {enabled:true,revision:this.revision,notice:{text:this.current.text,remaining:this.remaining()}};
  }
  send(ws){if(this.manager.clients.get(ws)?.role!=='viewer'||ws.readyState!==1||ws.bufferedAmount>128*1024)return;this.manager.sendTo(ws,{type:'break-notice',state:this.publicSnapshot()});}
  changed(){this.revision++;for(const ws of this.manager.clients.keys())this.send(ws);this.emit('event',{host:this.hostSnapshot(),stream:this.publicSnapshot({stream:true})});}
  /** 時間になったら一度だけ知らせ直す（画面の数え下ろしを0にそろえる。お知らせ自体は配信者が下ろすまで残す） */
  schedule(){
    clearTimeout(this.timer);this.timer=null;
    const left=this.remaining();if(left===null||left<=0)return;
    this.timer=setTimeout(()=>{this.timer=null;if(this.current)this.changed();},Math.min(left,LIMITS.minutes*60000)+50);
    this.timer.unref?.();
  }
  ready(){if(!this.loaded)throw Error('お知らせの準備中です');if(this.blocked)throw Error(this.error);if(!this.enabled)throw Error('お知らせは管理タブの「お試し機能」でオンにしてください');}

  /** 出す。minutes は 0（数え下ろし無し）か 1〜180 の整数 */
  show(text,minutes){
    this.ready();
    const clean=cleanText(text);if(!clean)throw Error(`文言は1〜${LIMITS.text}文字で入力してください`);
    if(!Number.isInteger(minutes)||minutes<0||minutes>LIMITS.minutes)throw Error(`時間は0〜${LIMITS.minutes}分で選んでください`);
    this.current={text:clean,minutes,endsAt:minutes?this.now()+minutes*60000:null};
    this.schedule();this.changed();return this.hostSnapshot();
  }
  clear(){this.ready();this.current=null;this.schedule();this.changed();return this.hostSnapshot();}
  async setShowOnStream(value){if(typeof value!=='boolean')throw Error('値が不正です');this.ready();this.showOnStream=value;this.used=true;this.changed();await this.save();return this.hostSnapshot();}
  /** よく使う文言を足す・消す */
  async addPreset(text){
    this.ready();const clean=cleanText(text);if(!clean)throw Error(`文言は1〜${LIMITS.text}文字で入力してください`);
    if(this.presets.includes(clean))throw Error('同じ文言がもうあります');
    if(this.presets.length>=LIMITS.presets)throw Error(`よく使う文言は${LIMITS.presets}個までです`);
    this.presets=[...this.presets,clean];this.used=true;this.changed();await this.save();return this.hostSnapshot();
  }
  async removePreset(text){this.ready();if(typeof text!=='string')throw Error('値が不正です');this.presets=this.presets.filter(t=>t!==text);this.used=true;this.changed();await this.save();return this.hostSnapshot();}
  handle(ws,message){if(message?.action!=='state'||this.manager.clients.get(ws)?.role!=='viewer')return;const now=this.now();if(now-(this.requests.get(ws)??-Infinity)<1000)return;this.requests.set(ws,now);this.send(ws);}
  stored(){return {version:1,showOnStream:this.showOnStream,presets:this.presets};}
  async save(){
    if(this.saving){await this.saving;return this.save();}
    if(!this.used||!this.file||this.blocked)return;
    this.saving=this.write(this.file,this.stored()).then(()=>{if(this.error){this.error='';this.changed();}})
      .catch(error=>{this.error='お知らせの保存に失敗しました。保存先を確認してください';this.changed();throw error;})
      .finally(()=>{this.saving=null;});
    await this.saving;
  }
  shutdown(){clearTimeout(this.timer);this.timer=null;this.removeAllListeners();}
}
module.exports={BreakNotice,LIMITS,DEFAULT_PRESETS,validData};

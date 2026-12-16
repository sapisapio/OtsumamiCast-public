const {EventEmitter}=require('events');
const {randomInt}=require('crypto');
const {ReplyTracker}=require('./reply-tracker');
const {atomicWriteJson,readJsonSafe}=require('./json-store');
// 玉の色と初めの重み（確率は 重み÷合計）。虹は虹色で表示する
const COLORS=[{id:'white',name:'白',weight:50},{id:'blue',name:'青',weight:25},{id:'yellow',name:'黄',weight:12},{id:'green',name:'緑',weight:8},{id:'red',name:'赤',weight:4},{id:'rainbow',name:'虹',weight:1}];
const DEFAULT_WEIGHTS=Object.fromEntries(COLORS.map(c=>[c.id,c.weight]));
const MAX_WEIGHT=10000;
/** 重みを確かめる。6色すべてが 0〜10000 の整数で、合計が1以上のときだけ通す。だめなら null */
function cleanWeights(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const out={};let total=0;
  for(const c of COLORS){const n=value[c.id];if(!Number.isInteger(n)||n<0||n>MAX_WEIGHT)return null;out[c.id]=n;total+=n;}
  return total>0?out:null;
}

class ReplyLottery extends EventEmitter {
  constructor(manager,{random=max=>randomInt(max),now=Date.now}={}){
    super();this.manager=manager;this.random=random;this.now=now;this.tracker=new ReplyTracker();this.weights={...DEFAULT_WEIGHTS};this.filePath=null;
    this.allowed=false;this.hadHost=manager.hasHost();this.revision=0;this.sequence=0;this.clearResults();this.requests=new WeakMap();
  }
  clearResults(){this.total=0;this.recent=[];this.counts=Object.fromEntries(COLORS.map(c=>[c.id,0]));}
  snapshot(){return {allowed:this.allowed,enabled:this.allowed&&this.manager.hasHost(),revision:this.revision,total:this.total,counts:{...this.counts},recent:this.recent.slice(),limited:this.tracker.limited};}
  send(ws,event){if(['host','viewer'].includes(this.manager.clients.get(ws)?.role)&&ws.readyState===1&&!(ws.bufferedAmount>128*1024))this.manager.sendTo(ws,{type:'reply-lottery',event});}
  publish(results=[],batchCount=results.length){
    const event={kind:results.length?'batch':'state',state:this.snapshot(),results:results.slice(-24),omitted:Math.max(0,batchCount-24)};
    for(const ws of this.manager.clients.keys())this.send(ws,event);this.emit('event',event);
  }
  setAllowed(value){
    if(typeof value!=='boolean')throw Error('許可の値が不正です');if(value===this.allowed)return this.snapshot();
    this.allowed=value;this.clearResults();this.revision++;this.publish();return this.snapshot();
  }
  /** 保存した重みを読む。ファイルは重みを変えるまで作らない。壊れていたら退避して初めの値 */
  async initialize(filePath){
    this.filePath=filePath;const result=await readJsonSafe(filePath,data=>!!cleanWeights(data?.weights));
    if(result.corrupt)console.error('[ReplyLottery] ガラガラの確率の設定が壊れていたので退避しました');
    if(result.found)this.weights=cleanWeights(result.data.weights);
  }
  getWeights(){return {...this.weights};}
  async setWeights(value){
    const weights=cleanWeights(value);if(!weights)throw Error('確率は0〜10000の整数で、合計が1以上になるようにしてください');
    if(this.filePath)await atomicWriteJson(this.filePath,{weights});
    this.weights=weights;return this.getWeights();
  }
  refresh(){const host=this.manager.hasHost();if(this.hadHost&&!host){this.allowed=false;this.clearResults();this.revision++;this.publish();}else if(host!==this.hadHost){this.revision++;this.publish();}this.hadHost=host;}
  observe({info,responses,baseline=false}={}){
    this.refresh();let batchCount=0;const results=[],wasLimited=this.tracker.limited;
    if(!info || !Array.isArray(responses))return;
    for(const res of responses){
      if(!this.tracker.accept(info,res,baseline) || !this.allowed || !this.manager.hasHost())continue;
      const total=COLORS.reduce((n,c)=>n+this.weights[c.id],0);
      const value=this.random(total);let sum=0;const color=COLORS.find(c=>{sum+=this.weights[c.id];return value<sum;})||COLORS[0];
      const number=info.feed?res.sourceNumber:res.number;
      const result={id:++this.sequence,number,color:color.id};batchCount++;this.total++;this.counts[color.id]++;
      this.recent.push(result);if(this.recent.length>12)this.recent.shift();
      // 一括取得でも全件抽選するが、送信とアニメーションの待ち行列は有限にする。
      results.push(result);if(results.length>24)results.shift();
    }
    if(results.length || wasLimited!==this.tracker.limited){this.revision++;this.publish(results,batchCount);}
  }
  handle(ws,message){
    if(message.action!=='state' || this.manager.clients.get(ws)?.role!=='viewer')return;
    const now=this.now();if(now-(this.requests.get(ws)??-Infinity)<1000)return;this.requests.set(ws,now);
    this.send(ws,{kind:'state',state:this.snapshot()});
  }
  close(){this.allowed=false;this.clearResults();this.removeAllListeners();}
}
module.exports={ReplyLottery,ReplyTracker,COLORS,DEFAULT_WEIGHTS,cleanWeights};

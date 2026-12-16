const {EventEmitter}=require('events');
const {randomInt}=require('crypto');
const {ReplyTracker}=require('./reply-tracker');
function judge(symbols){return symbols[0]===symbols[1]&&symbols[1]===symbols[2]?'triple':new Set(symbols).size===2?'pair':'none';}
class ReplySlot extends EventEmitter {
  constructor(manager,{random=()=>randomInt(5),now=Date.now}={}){
    super();this.manager=manager;this.random=random;this.now=now;this.tracker=new ReplyTracker();
    this.allowed=false;this.hadHost=manager.hasHost();this.revision=0;this.sequence=0;this.requests=new WeakMap();this.clearResults();
  }
  clearResults(){this.total=0;this.triples=0;this.pairs=0;this.recent=[];}
  snapshot(){return {allowed:this.allowed,enabled:this.allowed&&this.manager.hasHost(),revision:this.revision,total:this.total,triples:this.triples,pairs:this.pairs,recent:this.recent.slice(),limited:this.tracker.limited};}
  send(ws,event){if(['host','viewer'].includes(this.manager.clients.get(ws)?.role)&&ws.readyState===1&&!(ws.bufferedAmount>128*1024))this.manager.sendTo(ws,{type:'reply-slot',event});}
  publish(results=[],batchCount=results.length){
    const event={kind:results.length?'batch':'state',state:this.snapshot(),results:results.slice(-16),omitted:Math.max(0,batchCount-16)};
    for(const ws of this.manager.clients.keys())this.send(ws,event);this.emit('event',event);
  }
  setAllowed(value){if(typeof value!=='boolean')throw Error('許可の値が不正です');if(value===this.allowed)return this.snapshot();this.allowed=value;this.clearResults();this.revision++;this.publish();return this.snapshot();}
  refresh(){const host=this.manager.hasHost();if(this.hadHost&&!host){this.allowed=false;this.clearResults();this.revision++;this.publish();}else if(host!==this.hadHost){this.revision++;this.publish();}this.hadHost=host;}
  observe({info,responses,baseline=false}={}){
    this.refresh();if(!info||!Array.isArray(responses))return;const results=[],wasLimited=this.tracker.limited;let batchCount=0;
    for(const res of responses){
      if(!this.tracker.accept(info,res,baseline)||!this.allowed||!this.manager.hasHost())continue;
      // 結果は本体で決める。表示側の回転や停止操作で当選を変えない。
      const symbols=[this.random(),this.random(),this.random()],match=judge(symbols);
      const result={id:++this.sequence,number:info.feed?res.sourceNumber:res.number,symbols,match};
      this.total++;batchCount++;if(match==='triple')this.triples++;if(match==='pair')this.pairs++;
      this.recent.push(result);if(this.recent.length>8)this.recent.shift();results.push(result);if(results.length>16)results.shift();
    }
    if(results.length||wasLimited!==this.tracker.limited){this.revision++;this.publish(results,batchCount);}
  }
  handle(ws,message){if(message.action!=='state'||this.manager.clients.get(ws)?.role!=='viewer')return;const now=this.now();if(now-(this.requests.get(ws)??-Infinity)<1000)return;this.requests.set(ws,now);this.send(ws,{kind:'state',state:this.snapshot()});}
  close(){this.allowed=false;this.clearResults();this.removeAllListeners();}
}
module.exports={ReplySlot,judge};

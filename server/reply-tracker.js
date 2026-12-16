const {parseThreadUrl}=require('../bbs/thread-reader');
// 表示窓や受信方法に依存しない重複判定。過去の番号は捨てず、区間にまとめる。
class ReplyTracker {
  constructor(){this.threads=new Map();this.limited=false;this.revision=0;}
  identify(info,res){
    const target=parseThreadUrl(info?.feed?res?.sourceUrl:info?.url),number=info?.feed?res?.sourceNumber:res?.number;
    if(!target || !Number.isSafeInteger(number) || number<1 || number>1000000000)return null;
    try{const url=new URL(target.threadUrl);return {key:url.host.toLowerCase()+url.pathname,number};}catch{return null;}
  }
  accept(info,res,baseline=false){
    const item=this.identify(info,res);if(!item)return false;
    let row=this.threads.get(item.key);
    if(!row){if(this.threads.size>=512){if(!this.limited)this.revision++;this.limited=true;return false;}row={floor:0,ranges:[]};this.threads.set(item.key,row);this.revision++;}
    const n=item.number;
    if(baseline){if(n>row.floor)this.revision++;row.floor=Math.max(row.floor,n);row.ranges=row.ranges.filter(range=>range[1]>row.floor).map(([a,b])=>[Math.max(a,row.floor+1),b]);return false;}
    if(n<=row.floor || row.ranges.some(([a,b])=>n>=a&&n<=b))return false;
    row.ranges.push([n,n]);row.ranges.sort((a,b)=>a[0]-b[0]);
    const merged=[];for(const range of row.ranges){const last=merged.at(-1);if(last&&range[0]<=last[1]+1)last[1]=Math.max(last[1],range[1]);else merged.push(range);}
    // 番号の飛びが多い場合は古い穴を締め切り、同じレスの再抽選は防ぎ続ける。
    while(merged.length>128)row.floor=merged.shift()[1];row.ranges=merged;this.revision++;return true;
  }
  /** 保存する形（育成・遠征で共通） */
  toJSON(){return {limited:this.limited,threads:[...this.threads].map(([key,row])=>({key,floor:row.floor,ranges:row.ranges.map(r=>r.slice())}))};}
  /** validTrackerData を通った保存データから戻す */
  restore(data){this.threads=new Map(data.threads.map(row=>[row.key,{floor:row.floor,ranges:row.ranges.map(r=>r.slice())}]));this.limited=data.limited;}
}

const integer=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
/** 保存された既読の記録が正しい形か（数・長さ・並びの上限も見る） */
function validTrackerData(tracker){
  if(!tracker||typeof tracker.limited!=='boolean'||!Array.isArray(tracker.threads)||tracker.threads.length>512)return false;
  const keys=new Set(),check=new ReplyTracker();
  for(const row of tracker.threads){
    if(!row||typeof row.key!=='string'||row.key.length>2048||keys.has(row.key)||check.identify({url:'https://'+row.key},{number:1})?.key!==row.key||!integer(row.floor,1000000000)||!Array.isArray(row.ranges)||row.ranges.length>128)return false;
    keys.add(row.key);let last=row.floor;
    for(const range of row.ranges){if(!Array.isArray(range)||range.length!==2||!range.every(n=>integer(n,1000000000))||range[0]<=last||range[0]>range[1])return false;last=range[1];}
  }
  return true;
}

module.exports={ReplyTracker,validTrackerData};

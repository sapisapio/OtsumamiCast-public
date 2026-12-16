// 配信の画面に出るレス遊びの置き場所・大きさ・出す出さない（「あそび」タブでまとめて決める）
// settings\overlay-games.json に保存する。初めて変えるまでファイルは作らない（それまでは今までどおり左上に全部・等倍）
const {EventEmitter}=require('events');
const {readJsonSafe,atomicWriteJson,afterPrevious}=require('./json-store');

const GAMES=[{id:'lottery',name:'ガラガラ抽選'},{id:'slot',name:'ミニスロット'},{id:'pet',name:'おつまみっこ'},{id:'poll',name:'投票'},{id:'matching',name:'募集'},{id:'drum',name:'抽選'},{id:'topics',name:'話題'},{id:'expedition',name:'おつまみ遠征隊'}];
const CORNERS=[{id:'top-left',name:'左上'},{id:'top-right',name:'右上'},{id:'bottom-left',name:'左下'},{id:'bottom-right',name:'右下'}];
const IDS=new Set(GAMES.map(g=>g.id)),CORNER_IDS=new Set(CORNERS.map(c=>c.id)),SCALE={min:50,max:200};
const defaults=()=>Object.fromEntries(GAMES.map(g=>[g.id,{show:true,corner:'top-left',scale:100}]));
// 以前は参加企画を自由な位置へ動かせた（version 2 の position）。重なるのでやめ、読むときに捨てて四隅へ戻す
// 話題・募集・投票・抽選は各タブの「配信の画面に出す」で出し入れするので、置き方の「出さない」は使わない（以前の値も出すに戻す）
const CARDS=new Set(['matching','poll','drum','topics']);
const validPosition=position=>position===null||!!position&&['x','y'].every(key=>Number.isFinite(position[key])&&position[key]>=0&&position[key]<=1);
const validItem=v=>!!v&&typeof v.show==='boolean'&&CORNER_IDS.has(v.corner)&&Number.isInteger(v.scale)&&v.scale>=SCALE.min&&v.scale<=SCALE.max;
const validStored=v=>validItem(v)&&(v.position===undefined||validPosition(v.position));
function validData(d){return !!d&&[1,2].includes(d.version)&&!!d.games&&typeof d.games==='object'&&!Array.isArray(d.games)&&Object.keys(d.games).every(id=>IDS.has(id)&&validStored(d.games[id]));}

class OverlayGames extends EventEmitter {
  constructor({read=readJsonSafe,write=atomicWriteJson}={}){super();this.read=read;this.write=write;this.file=null;this.games=defaults();this.revision=0;this.pending=null;}
  async initialize(file){
    this.file=file;
    const result=await this.read(file,validData);
    if(result.corrupt)console.error('[配信の画面のレス遊び] 設定が壊れていたので退避し、初めの置き方に戻しました');
    if(result.found)for(const [id,v] of Object.entries(result.data.games))this.games[id]={show:CARDS.has(id)||v.show,corner:v.corner,scale:id==='topics'&&result.data.version===1&&v.scale===150?100:v.scale};
    this.revision++;
  }
  snapshot(){return {revision:this.revision,games:GAMES.map(g=>({...g,...this.games[g.id]})),corners:CORNERS.map(c=>({...c})),scale:{...SCALE}};}
  async save(next){
    if(this.file)await this.write(this.file,{version:2,games:next});
    this.games=next;this.revision++;const state=this.snapshot();this.emit('event',state);return state;
  }
  /** 1つのレス遊びの置き方を変える（変えたい所だけ渡す） */
  set(id,value){
    return this.queue(()=>this.setNow(id,value));
  }
  queue(work){
    this.pending=afterPrevious(this.pending).then(work);
    return this.pending;
  }
  async setNow(id,value){
    if(typeof id!=='string'||!IDS.has(id))throw Error('知らないレス遊びです');
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('値が不正です');
    const item={...this.games[id]};
    for(const key of ['show','corner','scale'])if(Object.hasOwn(value,key))item[key]=value[key];
    if(CARDS.has(id)&&item.show!==true)throw Error('このカードは各タブの「配信の画面に出す」で出し入れしてください');
    if(!validItem(item))throw Error(`置き場所は四隅、大きさは${SCALE.min}〜${SCALE.max}%で決めてください`);
    return this.save({...this.games,[id]:item});
  }
  reset(){return this.queue(()=>this.save(defaults()));}
}
module.exports={OverlayGames,GAMES,CORNERS,validData};

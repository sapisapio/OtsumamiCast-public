// おつまみ遠征隊（お試し機能）。ホストを開始している間、小隊が勝手に歩いて敵を倒し、素材と装備を拾う
// レスは中身を見ない。新着かどうかだけで、そのときの状況に合わせた行動が1つ起きる（1分に3回まで）
// 経験値は主に時間で入る。静かな間は「援護のため」がたまり（5分で満タン）、次のレスで大きな連携になる
// どの間隔でレスが来ても、同じ時間ならレスが多いほうが少しだけ多く手に入る（静かなほうが得にはならない）
const {EventEmitter}=require('events');
const crypto=require('crypto');
const fs=require('fs').promises;
const {ReplyTracker,validTrackerData}=require('./reply-tracker');
const {readJsonSafe,atomicWriteJson}=require('./json-store');

const MAX_LEVEL=50,STEPS=10,CHARGE_MAX=300,ACTIONS_PER_MINUTE=3,MAX_AREA=999,BIG=1000000000,LOG_MAX=30,LOG_TEXT=120;
const SLOTS=[{id:'weapon',name:'ぶき'},{id:'armor',name:'よろい'},{id:'charm',name:'おまもり'}];
// 地域ごとの名前・素材・敵（ほかの作品の名前は使わない）。10を越えたら2周目、3周目…と強くなる
const AREAS=[
  {name:'草原の小道',material:'やわらか草',gear:'草あみの',enemies:[['ころころ虫','🐛'],['のはらネズミ','🐭']]},
  {name:'静かな森',material:'どんぐり',gear:'かしの木の',enemies:[['もりカラス','🐦'],['きのこ坊','🍄']]},
  {name:'霧の湿地',material:'しめった苔',gear:'あし編みの',enemies:[['どろガエル','🐸'],['きりの影','👻']]},
  {name:'岩山のふもと',material:'まるい石',gear:'いしの',enemies:[['いわトカゲ','🦎'],['がけヤギ','🐐']]},
  {name:'古い洞窟',material:'光る砂',gear:'どうくつ銅の',enemies:[['ほらコウモリ','🦇'],['あなグマ','🦡']]},
  {name:'砂の丘',material:'ガラス玉',gear:'すなぬのの',enemies:[['すなサソリ','🦂'],['かぜヘビ','🐍']]},
  {name:'氷の谷',material:'こおりの欠片',gear:'ひょうけつの',enemies:[['ゆきウサギ','🐇'],['こおりオオカミ','🐺']]},
  {name:'火山のふち',material:'あつい鉱石',gear:'ようがんの',enemies:[['ひのこトカゲ','🦎'],['もえるイノシシ','🐗']]},
  {name:'雲の上の道',material:'くもの綿',gear:'てんくうの',enemies:[['かみなり鳥','🦅'],['くもクジラ','🐋']]},
  {name:'星見の塔',material:'ほしくず',gear:'ほしぼしの',enemies:[['とうの番人','🗿'],['よぞらの竜','🐉']]},
];
const SLOT_NOUN={weapon:'つるぎ',armor:'よろい',charm:'おまもり'};
const MATERIALS=AREAS.map(a=>a.material);
// 仲間。進んだ地域（その地域に着いたら）で仲間にできるようになる。主人公のほかに2人まで連れていける
const MEMBERS=[
  {id:'kenshi',name:'けんし',color:'#60a5fa',unlock:0,effect:'attack',value:0.15,desc:'攻撃 +15%'},
  {id:'kusushi',name:'くすし',color:'#f472b6',unlock:0,effect:'find',value:0.15,desc:'素材 +15%'},
  {id:'kakeashi',name:'かけあし',color:'#34d399',unlock:2,effect:'speed',value:0.15,desc:'歩く速さ +15%'},
  {id:'tatemochi',name:'たてもち',color:'#a78bfa',unlock:4,effect:'boss',value:0.25,desc:'ぬしに強い +25%'},
  {id:'utaite',name:'うたいて',color:'#fb923c',unlock:6,effect:'support',value:0.3,desc:'レスの援護 +30%'},
  {id:'mekiki',name:'めきき',color:'#facc15',unlock:8,effect:'gear',value:0.5,desc:'装備を拾いやすい +50%'},
];
const MEMBER_IDS=new Set(MEMBERS.map(m=>m.id)),PARTY_SIZE=2,DEFAULT_PARTY=['kenshi','kusushi'];
const LOG_KINDS=new Set(['start','level','boss','lose','gear','combo','member']);
// 図鑑の項目：敵（地域:番号、ぬしは地域:boss）・装備（地域:部位）・素材（名前）
const ENEMY_KEYS=new Set(AREAS.flatMap((a,i)=>[...a.enemies.map((_,j)=>`${i}:${j}`),`${i}:boss`]));
const GEAR_KEYS=new Set(AREAS.flatMap((_,i)=>SLOTS.map(s=>`${i}:${s.id}`)));

/** レベルNからN+1に要る経験値（ゆるやかに増える） */
const xpNeed=level=>Math.round(20*Math.pow(level,1.6));
/** レベルで上がる力（攻撃・素材の拾いやすさ・歩く速さ） */
const levelStats=level=>({attack:20+7*(level-1),find:1+0.02*(level-1),interval:Math.max(15,30-0.3*(level-1))});
const areaPower=area=>Math.round(15*Math.pow(1.45,area));
const areaInfo=area=>{const base=AREAS[area%AREAS.length],round=Math.floor(area/AREAS.length)+1;return {...base,label:round>1?`${base.name}（${round}周目）`:base.name,round};};
const integer=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const cleanName=s=>typeof s==='string'&&s.length>0&&[...s].length<=24&&!/[\x00-\x1f\x7f]/.test(s);
const uniqueList=(a,max,ok)=>Array.isArray(a)&&a.length<=max&&new Set(a).size===a.length&&a.every(ok);

function validData(d){
  if(!d||d.version!==1||!integer(d.level,MAX_LEVEL)||d.level<1||!integer(d.xp,BIG)||!integer(d.area,MAX_AREA)||!integer(d.best,MAX_AREA)||!integer(d.step,STEPS))return false;
  if(!['wins','found','cheer','actions'].every(k=>integer(d[k],BIG)))return false;
  if(!d.materials||typeof d.materials!=='object'||Array.isArray(d.materials)||Object.keys(d.materials).some(k=>!MATERIALS.includes(k)||!integer(d.materials[k],BIG)))return false;
  if(!d.equip||typeof d.equip!=='object'||Object.keys(d.equip).some(k=>!SLOT_NOUN[k]))return false;
  for(const s of SLOTS){const e=d.equip[s.id];if(e!==null&&!(e&&cleanName(e.name)&&integer(e.power,BIG)))return false;}
  // 0.2.37 で足したもの（0.2.36 の保存には無いので、無ければ初めの値）
  if(d.party!==undefined&&!(Array.isArray(d.party)&&d.party.length===PARTY_SIZE&&d.party.every(id=>id===null||MEMBER_IDS.has(id))&&new Set(d.party.filter(Boolean)).size===d.party.filter(Boolean).length))return false;
  if(d.showLog!==undefined&&typeof d.showLog!=='boolean')return false;
  if(d.log!==undefined&&!(Array.isArray(d.log)&&d.log.length<=LOG_MAX&&d.log.every(e=>e&&typeof e.text==='string'&&e.text.length<=LOG_TEXT&&!/[\x00-\x1f\x7f]/.test(e.text)&&LOG_KINDS.has(e.kind)&&integer(e.at,Number.MAX_SAFE_INTEGER))))return false;
  if(d.dex!==undefined){const x=d.dex;if(!x||!uniqueList(x.enemies,ENEMY_KEYS.size,k=>ENEMY_KEYS.has(k))||!uniqueList(x.materials,MATERIALS.length,k=>MATERIALS.includes(k))||!x.gear||typeof x.gear!=='object'||Array.isArray(x.gear)||Object.keys(x.gear).some(k=>!GEAR_KEYS.has(k)||!integer(x.gear[k],BIG)))return false;}
  return validTrackerData(d.tracker);
}

class Expedition extends EventEmitter {
  constructor(manager,{read=readJsonSafe,write=atomicWriteJson,now=Date.now,random=()=>crypto.randomInt(1000000)/1000000,autoTick=true,heroImage=()=>''}={}){
    super();this.manager=manager;this.read=read;this.write=write;this.now=now;this.random=random;this.autoTick=autoTick;this.heroImage=heroImage;
    this.tracker=new ReplyTracker();this.enabled=false;this.revision=0;this.requests=new WeakMap();
    this.file=null;this.loaded=true;this.used=false;this.dirty=false;this.blocked=false;this.error='';this.saving=null;this.timer=null;this.saveTimer=null;
    this.state={level:1,xp:0,area:0,best:0,step:0,wins:0,found:0,cheer:0,actions:0,materials:{},equip:{weapon:null,armor:null,charm:null},
      party:DEFAULT_PARTY.slice(),showLog:true,log:[],dex:{enemies:[],gear:{},materials:[]}};
    // 保存しないもの（配信ごとに始めから）
    this.last=null;this.walk=0;this.charge=0;this.recentActions=[];this.event={text:'',kind:'',at:0};this.running=false;
  }
  async initialize(file){
    this.file=file;this.loaded=false;
    try{
      const stat=await fs.stat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(stat?.size>1024*1024)throw Error('遠征のデータの容量が上限を超えています');
      const result=await this.read(file,validData);
      if(result.corrupt&&!result.quarantined)throw Error('壊れた遠征のデータを退避できませんでした');
      if(result.found){const d=result.data,x=d.dex;
        this.state={level:d.level,xp:d.xp,area:d.area,best:d.best,step:d.step,wins:d.wins,found:d.found,cheer:d.cheer,actions:d.actions,materials:{...d.materials},
          equip:{weapon:d.equip.weapon??null,armor:d.equip.armor??null,charm:d.equip.charm??null},
          party:d.party?d.party.slice():DEFAULT_PARTY.slice(),showLog:d.showLog??true,log:(d.log||[]).map(e=>({text:e.text,kind:e.kind,at:e.at})),
          dex:x?{enemies:x.enemies.slice(),gear:{...x.gear},materials:x.materials.slice()}:{enemies:[],gear:{},materials:[]}};
        this.tracker.restore(d.tracker);this.used=true;}
      else if(result.corrupt)this.error='壊れた遠征のデータを退避し、はじめから出発しました';
    }catch(error){this.blocked=true;this.error='遠征のデータを読み込めません。保存先を確認してください';console.error('[遠征]',error);}
    finally{this.loaded=true;this.revision++;}
  }
  setEnabled(value){
    if(typeof value!=='boolean')throw Error('値が不正です');if(value===this.enabled)return;
    this.enabled=value;this.last=null;
    if(value&&this.autoTick&&!this.timer){this.timer=setInterval(()=>this.tick(),1000);this.timer.unref?.();}
    if(!value){clearInterval(this.timer);this.timer=null;}
    this.changed();
  }

  // ---- 計算 ----
  /** 連れている仲間の効き目の合計（effect ごと） */
  bonus(effect){return this.state.party.reduce((sum,id)=>{const m=MEMBERS.find(x=>x.id===id);return sum+(m&&m.effect===effect?m.value:0);},0);}
  power(){return Math.round((levelStats(this.state.level).attack+SLOTS.reduce((sum,s)=>sum+(this.state.equip[s.id]?.power||0),0))*(1+this.bonus('attack')));}
  interval(){return levelStats(this.state.level).interval/(1+this.bonus('speed'));}
  winReward(){const a=this.state.area;return {xp:3+2*a,material:Math.max(1,Math.floor(levelStats(this.state.level).find*(1+this.bonus('find'))*(1+a*0.5)))};}
  gainXp(n){
    const s=this.state;if(s.level>=MAX_LEVEL){s.xp=0;return false;}
    s.xp=Math.min(BIG,s.xp+Math.max(0,Math.round(n)));let up=false;
    while(s.level<MAX_LEVEL&&s.xp>=xpNeed(s.level)){s.xp-=xpNeed(s.level);s.level++;up=true;}
    if(s.level>=MAX_LEVEL)s.xp=0;
    return up;
  }
  gainMaterial(n){const m=areaInfo(this.state.area).material,v=Math.max(0,Math.round(n));if(!v)return 0;this.state.materials[m]=Math.min(BIG,(this.state.materials[m]||0)+v);this.see('materials',m);return v;}
  /** 図鑑に載せる */
  see(kind,key,round){const x=this.state.dex;if(kind==='gear'){x.gear[key]=Math.max(x.gear[key]||0,round);}else if(!x[kind].includes(key))x[kind].push(key);}
  /** 装備を1つ拾う。今のより強ければ自動で着ける */
  findGear(){
    const s=this.state,slot=SLOTS[Math.floor(this.random()*SLOTS.length)%SLOTS.length],info=areaInfo(s.area);
    const power=Math.max(1,Math.round(areaPower(s.area)*0.15*(0.7+0.6*this.random())));
    const name=`${info.gear}${SLOT_NOUN[slot.id]}${info.round>1?'+'+(info.round-1):''}`;
    s.found=Math.min(BIG,s.found+1);this.see('gear',`${s.area%AREAS.length}:${slot.id}`,info.round);
    const wear=!s.equip[slot.id]||s.equip[slot.id].power<power;if(wear)s.equip[slot.id]={name,power};
    return {name,power,wear};
  }
  setEvent(text,kind,log=false){
    this.event={text,kind,at:this.now()};
    if(!log)return;
    // 何も起きないまま出発をくり返したときは、出発の記録を1つにまとめる
    const list=this.state.log.at(-1)?.kind==='start'&&kind==='start'?this.state.log.slice(0,-1):this.state.log;
    this.state.log=[...list,{text:text.slice(0,LOG_TEXT),kind,at:this.event.at}].slice(-LOG_MAX);
  }
  /** 敵に1回会う。ふつうの敵には負けても素材を少し拾う。ぬしに負けたら手前に戻って集め続ける */
  encounter(){
    const s=this.state,info=areaInfo(s.area),boss=s.step>=STEPS,index=Math.floor(this.random()*info.enemies.length)%info.enemies.length;
    const pick=info.enemies[index];
    const enemy=boss?{name:`${info.name}のぬし`,icon:pick[1]}:{name:pick[0],icon:pick[1]};
    const strength=areaPower(s.area)*(boss?1.3:0.6+0.4*this.random());
    const win=this.power()*(boss?1+this.bonus('boss'):1)*(0.85+0.3*this.random())>=strength;
    const reward=this.winReward();
    if(!win){
      this.gainMaterial(reward.material/2);
      if(boss){s.step=STEPS-3;this.setEvent(`${enemy.icon} ${enemy.name}に押し返された。手前で力をためる`,'lose',true);}
      else this.setEvent(`${enemy.icon} ${enemy.name}から逃げつつ${info.material}を拾った`,'lose');
      return;
    }
    this.see('enemies',`${s.area%AREAS.length}:${boss?'boss':index}`);
    s.wins=Math.min(BIG,s.wins+1);const up=this.gainXp(reward.xp);this.gainMaterial(reward.material);
    let text=`${enemy.icon} ${enemy.name}をたおした`,kind=up?'level':boss?'boss':'win',log=up||boss;
    if(boss){
      if(s.area<MAX_AREA){s.area++;if(s.area>s.best){s.best=s.area;this.unlockNews();}}s.step=0;text+=`。${areaInfo(s.area).label}へ`;
    }else{s.step++;if(this.random()<0.08*(1+this.bonus('gear'))){const g=this.findGear();text+=`。${g.name}を拾った${g.wear?'（装備した）':''}`;log=true;if(kind==='win')kind='gear';}}
    if(up)text+=`。レベル${s.level}になった`;
    this.setEvent(text,kind,log);
  }
  /** 新しい地域に着いて仲間にできる人が増えたら記録に残す */
  unlockNews(){for(const m of MEMBERS)if(m.unlock===this.state.best)this.setEvent(`🤝 ${m.name}が仲間にできるようになった`,'member',true);}
  /** 新着レス1件ぶんの行動。ためた時間が長いほど大きい（1分に3回まで。超えた分は応援の表示だけ） */
  replyAction(){
    const now=this.now();this.recentActions=this.recentActions.filter(t=>now-t<60000);
    if(this.recentActions.length>=ACTIONS_PER_MINUTE){this.state.cheer=Math.min(BIG,this.state.cheer+1);this.setEvent('📣 応援が届いた','cheer');return;}
    this.recentActions.push(now);this.state.actions=Math.min(BIG,this.state.actions+1);
    const c=Math.min(this.charge,CHARGE_MAX),scale=(0.2+1.8*c/CHARGE_MAX)*(1+this.bonus('support'));this.charge=0;
    const reward=this.winReward();const up=this.gainXp(Math.max(1,reward.xp*scale));this.gainMaterial(Math.max(1,reward.material*scale));
    let text,kind='action',log=false;
    if(c>=120){text=`✨ ためた力で連携技！`;kind='combo';log=true;}
    else if(c>=30)text='⚔ 援護攻撃';
    else text='🎁 宝箱を開けた';
    if(kind==='combo'||this.random()<0.1*(1+this.bonus('gear'))){const g=this.findGear();text+=`。${g.name}を見つけた${g.wear?'（装備した）':''}`;log=true;if(kind==='action')kind='gear';}
    if(up){text+=`。レベル${this.state.level}になった`;kind='level';log=true;}
    this.setEvent(text,kind,log);
  }
  /** 時間を進める。ホストを開始していてオンのときだけ。止まっていた間はさかのぼらない */
  tick(){
    const run=this.enabled&&this.loaded&&!this.blocked&&this.manager.hasHost();
    if(!run){this.last=null;if(this.running){this.running=false;this.changed();}return;}
    const now=this.now();
    if(!this.running){this.running=true;this.last=now;this.used=true;this.setEvent('🚩 出発！','start',true);this.changed();this.markDirty();return;}
    const dt=Math.min(5,Math.max(0,(now-this.last)/1000));this.last=now;
    this.charge=Math.min(CHARGE_MAX,this.charge+dt);this.walk+=dt;
    const interval=this.interval();let met=false;
    while(this.walk>=interval){this.walk-=interval;this.encounter();met=true;}
    if(met){this.changed();this.markDirty();}
  }
  observe({info,responses,baseline=false}={}){
    if(!this.loaded||this.blocked||!info||!Array.isArray(responses))return;
    const before=this.tracker.revision;let acted=0;
    for(const res of responses){
      if(!this.tracker.accept(info,res,baseline)||res.deleted===true)continue;
      if(this.running&&this.enabled&&this.manager.hasHost()){this.replyAction();acted++;}
    }
    if(acted)this.changed();
    if((acted||this.tracker.revision!==before)&&this.used)this.markDirty();
  }

  // ---- 配信者の操作（本体の画面だけ） ----
  ready(){if(!this.loaded)throw Error('遠征隊の準備中です');if(this.blocked)throw Error(this.error);if(!this.enabled)throw Error('遠征隊は「あそび」タブでオンにしてください');}
  async apply(fn){this.ready();fn();this.used=true;this.dirty=true;this.changed();await this.flush();return this.hostSnapshot();}
  /** 仲間の入れ替え（配信の前後だけ。歩いている間は変えない） */
  async setMember(slot,id){
    if(!Number.isInteger(slot)||slot<0||slot>=PARTY_SIZE)throw Error('入れる場所が不正です');
    if(id!==null&&!MEMBER_IDS.has(id))throw Error('知らない仲間です');
    return this.apply(()=>{
      if(this.running)throw Error('仲間はホストを開始する前か、解除したあとに入れ替えてください');
      if(id!==null&&MEMBERS.find(m=>m.id===id).unlock>this.state.best)throw Error('まだ仲間にできません');
      const party=this.state.party.slice();const other=party.indexOf(id);if(id!==null&&other>=0&&other!==slot)party[other]=party[slot];
      party[slot]=id;this.state.party=party;
    });
  }
  async setShowLog(value){if(typeof value!=='boolean')throw Error('値が不正です');return this.apply(()=>{this.state.showLog=value;});}

  // ---- 表示 ----
  publicSnapshot(){
    if(!this.enabled)return {enabled:false,revision:this.revision};
    const s=this.state,info=areaInfo(s.area);
    // 主人公の見た目は Vcast の画像（保存済みの /images/ の画像だけ。無ければ画面で仮の丸）
    const image=String(this.heroImage()||''),hero=/^\/images\/[A-Za-z0-9._-]{1,200}(\?v=\d{1,20})?$/.test(image)?image:'';
    return {enabled:true,revision:this.revision,running:this.running,hero,level:s.level,maxLevel:MAX_LEVEL,xp:s.xp,need:s.level>=MAX_LEVEL?0:xpNeed(s.level),
      area:info.label,step:s.step,steps:STEPS,boss:s.step>=STEPS,power:this.power(),interval:Math.round(this.interval()*10)/10,walk:Math.round(this.walk*10)/10,
      charge:Math.round(Math.min(this.charge,CHARGE_MAX)/CHARGE_MAX*100),event:{...this.event},
      party:s.party.map(id=>{const m=MEMBERS.find(x=>x.id===id);return m?{name:m.name,color:m.color}:null;}),
      log:s.showLog?s.log.slice(-3).map(e=>({...e})):[],
      equip:SLOTS.map(slot=>({slot:slot.name,name:s.equip[slot.id]?.name||'',power:s.equip[slot.id]?.power||0}))};
  }
  hostSnapshot(){
    const s=this.state,st=levelStats(s.level),x=s.dex;
    const dex=AREAS.map((a,i)=>({area:a.name,material:x.materials.includes(a.material)?a.material:'',
      enemies:[...a.enemies.map((e,j)=>x.enemies.includes(`${i}:${j}`)?`${e[1]} ${e[0]}`:''),x.enemies.includes(`${i}:boss`)?`👑 ${a.name}のぬし`:''],
      gear:SLOTS.map(sl=>x.gear[`${i}:${sl.id}`]?`${a.gear}${SLOT_NOUN[sl.id]}${x.gear[`${i}:${sl.id}`]>1?`（${x.gear[`${i}:${sl.id}`]}周目まで）`:''}`:'')}));
    return {...this.publicSnapshot(),error:this.error,blocked:this.blocked,limited:this.tracker.limited,best:areaInfo(s.best).label,wins:s.wins,found:s.found,cheer:s.cheer,actions:s.actions,
      find:Math.round(st.find*(1+this.bonus('find'))*100),materials:MATERIALS.filter(m=>s.materials[m]).map(m=>({name:m,count:s.materials[m]})),
      members:MEMBERS.map(m=>({id:m.id,name:m.name,color:m.color,desc:m.desc,unlocked:m.unlock<=s.best,unlockArea:AREAS[m.unlock].name})),
      partyIds:s.party.slice(),showLog:s.showLog,fullLog:s.log.map(e=>({...e})),dex};
  }
  send(ws){if(this.manager.clients.get(ws)?.role!=='viewer'||ws.readyState!==1||ws.bufferedAmount>128*1024)return;this.manager.sendTo(ws,{type:'expedition',state:this.publicSnapshot()});}
  changed(){this.revision++;for(const ws of this.manager.clients.keys())this.send(ws);this.emit('event',{host:this.hostSnapshot(),stream:this.publicSnapshot()});}
  handle(ws,message){if(message?.action!=='state'||this.manager.clients.get(ws)?.role!=='viewer')return;const now=this.now();if(now-(this.requests.get(ws)??-Infinity)<1000)return;this.requests.set(ws,now);this.send(ws);}

  // ---- 保存（オンにして歩き出すまでファイルを作らない） ----
  stored(){const s=this.state;return {version:1,...s,materials:{...s.materials},equip:{...s.equip},party:s.party.slice(),log:s.log.map(e=>({...e})),dex:{enemies:s.dex.enemies.slice(),gear:{...s.dex.gear},materials:s.dex.materials.slice()},tracker:this.tracker.toJSON()};}
  markDirty(){if(!this.used||this.blocked)return;this.dirty=true;if(this.file&&!this.saveTimer){this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.flush().catch(error=>console.error('[遠征保存]',error));},15000);this.saveTimer.unref?.();}}
  async flush(){
    clearTimeout(this.saveTimer);this.saveTimer=null;
    if(this.saving){await this.saving;return this.flush();}
    if(!this.dirty||!this.file||this.blocked)return;
    const data=this.stored();this.dirty=false;
    this.saving=this.write(this.file,data).then(()=>{if(this.error){this.error='';this.changed();}})
      .catch(error=>{this.dirty=true;this.error='遠征の保存に失敗しました。保存先を確認してください';this.changed();throw error;})
      .finally(()=>{this.saving=null;});
    await this.saving;if(this.dirty)return this.flush();
  }
  close(){clearInterval(this.timer);this.timer=null;this.running=false;this.removeAllListeners();}
}
module.exports={Expedition,validData,xpNeed,levelStats,areaPower,MAX_LEVEL,CHARGE_MAX,ACTIONS_PER_MINUTE,STEPS,MEMBERS,LOG_MAX};

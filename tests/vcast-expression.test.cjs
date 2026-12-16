const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const sharp=require('sharp');
const {Timeline,frameIndex}=require('../public/js/vcast-expression');
const store=require('../server/vcast-expression-store');
const Config=require('../server/vcast-config');
const config={blink:{interval:.5,frames:[{src:'blink'}]},mouth:{duration:.3,frames:[{src:'a'},{src:'b'}]}};

test('複数画像は最後まで進んで逆順で戻り、1枚でも開閉する',()=>{
 assert.deepEqual([0,.2,.4,.6,.8].map(p=>frameIndex(2,p)),[0,1,2,1,0]);
 assert.deepEqual([0,.34,.67].map(p=>frameIndex(1,p)),[0,1,0]);
});
test('長く喋っても口を閉じて繰り返し、合間に瞬きする',()=>{
 const player=new Timeline(config,0,()=>.5);let mouthCycles=0,blinks=0,previous=null,base=0;
 for(let now=0;now<3000;now+=10){
  const state=player.tick(now,true);
  if(!state)base++;
  if(state?.kind!==previous){if(state?.kind==='mouth')mouthCycles++;if(state?.kind==='blink')blinks++;}
  if(state?.kind==='mouth')assert.ok(frameIndex(2,state.progress)<=2);
  previous=state?.kind;
 }
 assert.ok(mouthCycles>=5);assert.ok(blinks>=3);assert.ok(base>0);
});
test('無音になったら開閉を最後まで進め、次の口パクを開始しない',()=>{
 const player=new Timeline({...config,blink:{frames:[]}},0);
 assert.equal(player.tick(0,true).kind,'mouth');
 assert.equal(player.tick(150,false).kind,'mouth');
 assert.equal(player.tick(300,false),null);
 assert.equal(player.tick(1000,false),null);
 player.reset({...config,mouth:{duration:.1,frames:[{}]},blink:{frames:[]}},0);
 player.tick(0,true);assert.equal(player.tick(100,true),null);
});
async function fixture(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ots-expression-'));
 const server={IMAGE_DIR:path.join(root,'images'),STAMP_DIR:path.join(root,'stamps'),IMAGE_PUBLIC_PATH:'/images'};
 const manager=new Config(path.join(root,'config.json'));await manager.initialize();
 const png=await sharp({create:{width:32,height:32,channels:4,background:'#ed6d75'}}).png().toBuffer();
 const data='data:image/png;base64,'+png.toString('base64');
 return {root,server,manager,png,data};
}
test('表情画像はファイル保存し、並べ替え・再読込・削除後の整理を維持する',async()=>{
 const f=await fixture();
 const second=await sharp(f.png).negate().png().toBuffer();
 let result=await store.update(f.manager,{avatarImage:f.data,mouth:{duration:.25,frames:[{src:f.data,name:'通常'},{src:'data:image/png;base64,'+second.toString('base64'),name:'開き口'}]}},f.server);
 const before=result.mouth.frames.map(x=>x.src);assert.notEqual(before[0],before[1]);
 assert.ok(before.every(x=>/^\/images\/vcast-expression-/.test(x)));
 result=await store.update(f.manager,{mouth:{...result.mouth,frames:[...result.mouth.frames].reverse()}},f.server);
 assert.deepEqual(result.mouth.frames.map(x=>x.src),before.reverse());
 const next=new Config(f.manager.configPath);await next.initialize();assert.equal(next.getAll().mouth.duration,.25);
 await store.update(f.manager,{mouth:{duration:.25,frames:[]}},f.server);
 assert.deepEqual((await fs.readdir(f.server.IMAGE_DIR)).filter(x=>x.startsWith('vcast-expression-')),[]);
});
test('寸法不一致・不正な画像・外部URL・範囲外の設定は保存せず、元の設定を保つ',async()=>{
 const f=await fixture();await store.update(f.manager,{avatarImage:f.data},f.server);
 const original=f.manager.getAll();
 const other='data:image/png;base64,'+(await sharp(f.png).resize(16).png().toBuffer()).toString('base64');
 for(const payload of [
  {blink:{frames:[{src:other}],interval:4}},
  {mouth:{frames:[{src:'data:image/png;base64,YmFk'}],duration:.3}},
  {mouth:{frames:[{src:'https://example.test/a.png'}],duration:.3}},
  {mouth:{frames:[],duration:2}},
  {blink:{frames:[],interval:0}}
 ]){await assert.rejects(store.update(f.manager,payload,f.server));assert.deepEqual(f.manager.getAll(),original);}
 assert.deepEqual((await fs.readdir(f.server.IMAGE_DIR)).filter(x=>x.startsWith('vcast-expression-')),[]);
});

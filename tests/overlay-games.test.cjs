// 配信の画面のレス遊びの置き方：初めは今までどおり・変えるまでファイルを作らない・値の検査・保存・権限
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {OverlayGames,GAMES,validData}=require('../server/overlay-games');
const {registerOverlayGames}=require('../ipc/overlay-games-handlers');

test('初めは全部を左上に等倍で出し、変えるまでファイルを作らない',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-og-'));
  try{
    const file=path.join(dir,'overlay-games.json');const o=new OverlayGames();await o.initialize(file);
    assert.equal(fs.existsSync(file),false);
    assert.deepEqual(o.snapshot().games.map(g=>[g.id,g.show,g.corner,g.scale]),GAMES.map(g=>[g.id,true,'top-left',100]));
    const seen=[];o.on('event',s=>seen.push(s));
    await Promise.all([o.set('expedition',{corner:'bottom-right',scale:150}),o.set('pet',{show:false}),o.set('matching',{corner:'top-right',position:{x:.35,y:.5}})]);
    assert.equal(seen.length,3);assert.equal(validData(JSON.parse(fs.readFileSync(file,'utf8'))),true);
    const p=new OverlayGames();await p.initialize(file);const g=Object.fromEntries(p.snapshot().games.map(x=>[x.id,x]));
    assert.deepEqual([g.expedition.corner,g.expedition.scale,g.expedition.show],['bottom-right',150,true]);assert.equal(g.pet.show,false);assert.equal(g.matching.corner,'top-right');assert.equal(Object.hasOwn(g.matching,'position'),false);
    await p.reset();assert.equal(p.snapshot().games.every(x=>x.show&&x.corner==='top-left'&&x.scale===100),true);
    fs.writeFileSync(file,JSON.stringify({version:1,games:{pet:{show:true,corner:'middle',scale:100}}}));
    const q=new OverlayGames();await q.initialize(file);assert.equal(q.snapshot().games.find(x=>x.id==='pet').corner,'top-left');
    assert.ok(fs.readdirSync(dir).some(n=>n.includes('.corrupt-')));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('知らないレス遊び・おかしな隅や大きさは断り、設定は変わらない',async()=>{
  const o=new OverlayGames();const before=JSON.stringify(o.snapshot().games);
  for(const [id,v] of [['__proto__',{show:false}],['nope',{show:false}],[1,{}],['pet',null],['pet',[]],['pet',{corner:'center'}],['pet',{scale:49}],['pet',{scale:201}],['pet',{scale:100.5}],['pet',{show:'no'}]])
    await assert.rejects(o.set(id,v));
  assert.equal(JSON.stringify(o.snapshot().games),before);
  await o.set('pet',{scale:200,extra:1});assert.equal(Object.hasOwn(o.games.pet,'extra'),false);
});

test('IPC：変えるのは本体だけ、配信の画面は読むだけ',async()=>{
  const handlers={},sent=[],calls=[];let listener;
  const server={ready:Promise.resolve(),getOverlayGames:()=>({g:1}),setOverlayGame:(...a)=>{calls.push(a);return 1;},resetOverlayGames:()=>{calls.push('reset');return 1;},onOverlayGames:cb=>{listener=cb;}};
  registerOverlayGames({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(['main',...v])}})},overlayManager:{sendToOverlay:(...v)=>sent.push(['overlay',...v])}});
  await assert.rejects(handlers['overlay-games-set']({app:true},'pet',{show:false}));await assert.rejects(handlers['overlay-games-reset']({app:true}));await assert.rejects(handlers['overlay-games-state']({}));
  assert.deepEqual(await handlers['overlay-games-state']({app:true}),{g:1});
  await handlers['overlay-games-set']({main:true},'pet',{show:false});await handlers['overlay-games-reset']({main:true});assert.deepEqual(calls,[['pet',{show:false}],'reset']);
  listener({s:1});assert.deepEqual(sent,[['main','overlay-games',{s:1}],['overlay','overlay-games',{s:1}]]);
});

test('以前の話題150%は新しい100%に対応し、保存後は再換算されない', async () => {
  let saved={version:1,games:{topics:{show:true,corner:'top-right',scale:150},pet:{show:true,corner:'top-left',scale:150}}};
  const opts={read:async()=>({found:true,data:saved}),write:async(_,value)=>{saved=value;}};
  const list=new OverlayGames(opts);
  await list.initialize('test');
  assert.equal(list.snapshot().games.find(game=>game.id==='topics').scale,100);
  assert.equal(list.snapshot().games.find(game=>game.id==='pet').scale,150);
  await list.set('topics',{scale:150});
  assert.equal(saved.version,2);
  const loaded=new OverlayGames(opts);
  await loaded.initialize('test');
  assert.equal(loaded.snapshot().games.find(game=>game.id==='topics').scale,150);
});

test('自由な位置はやめた：以前の位置は捨てて隅に戻し、話題・募集・投票・抽選は置き方で隠さない', async () => {
  const saved={version:2,games:{topics:{show:false,corner:'bottom-right',scale:125,position:{x:.5,y:.5}},drum:{show:true,corner:'top-left',scale:100,position:{x:.2,y:.9}},pet:{show:false,corner:'top-left',scale:100}}};
  const o=new OverlayGames({read:async()=>({found:true,data:saved}),write:async()=>{}});
  await o.initialize('test');
  const g=Object.fromEntries(o.snapshot().games.map(x=>[x.id,x]));
  assert.deepEqual([g.topics.show,g.topics.corner,g.topics.scale,Object.hasOwn(g.topics,'position')],[true,'bottom-right',125,false]);
  assert.equal(Object.hasOwn(g.drum,'position'),false);
  assert.equal(g.pet.show,false);
  for(const id of ['matching','poll','drum','topics'])await assert.rejects(o.set(id,{show:false}));
  await o.set('poll',{corner:'bottom-left',scale:150});
  assert.deepEqual([o.games.poll.corner,o.games.poll.scale],['bottom-left',150]);
});

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os');
const {ReplyPet,validData}=require('../server/reply-pet');const {registerReplyPet}=require('../ipc/reply-pet-handlers');
const info={url:'https://bbs.jpnkn.com/test/read.cgi/sapio/77/'};
function fixture(options={}){let host=true,time=1000;const messages=[],manager={clients:new Map(),hasHost:()=>host,sendTo:(ws,message)=>messages.push({ws,...message})};const pet=new ReplyPet(manager,{now:()=>time,...options});const ws={readyState:1,bufferedAmount:0};manager.clients.set(ws,{role:'viewer'});
 return {pet,manager,ws,messages,host(v){host=v;pet.refresh();},advance(){time+=1000;},observe(numbers,baseline=false,body='レス'){pet.observe({info,responses:numbers.map(number=>({number,body})),baseline});}};}
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-pet-'));t.after(()=>{for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});return path.join(dir,'reply-pet-state.json');}
test('育成は初期OFFで、初回・停止中・削除レスは加算せず、新着だけ成長する',()=>{
 const f=fixture();f.observe([1]);f.pet.setAllowed(true);f.observe([1,2,3],true);f.observe([3,4]);assert.equal(f.pet.pet.xp,1);f.pet.observe({info,responses:[{number:5,deleted:true}]});assert.equal(f.pet.pet.xp,1);
 f.pet.setAllowed(false);f.observe([6]);f.pet.setAllowed(true);f.observe([6,7]);assert.equal(f.pet.pet.xp,2);assert.throws(()=>f.pet.setAllowed('true'));f.pet.close();
});
test('レスで5段階へ進化し、大量受信でも1通知・状態だけで演出を積み上げない',()=>{
 const f=fixture();f.pet.setAllowed(true);let before=0;for(const [xp,stage,next] of [[9,0,10],[10,1,50],[50,2,200],[200,3,1000],[1000,4,null]]){f.observe(Array.from({length:xp-before},(_,i)=>before+i+1));before=xp;assert.equal(f.pet.snapshot().stage,stage);assert.equal(f.pet.snapshot().nextXp,next);}
 f.messages.length=0;f.observe(Array.from({length:10000},(_,i)=>i+1001));assert.equal(f.pet.pet.xp,11000);assert.equal(f.messages.length,1);assert.ok(JSON.stringify(f.pet.snapshot()).length<1024);f.pet.close();
});
test('コメント先頭のお世話だけを認識し、各値を0〜100に保ち、停止中は変えない',()=>{
 const f=fixture();f.pet.setAllowed(true);f.pet.pet.hunger=5;f.observe([1],false,'!ごはん おかわり');assert.equal(f.pet.pet.hunger,29);f.pet.pet.mood=0;f.observe([2],false,'!あそぶ');assert.equal(f.pet.pet.mood,25);f.pet.pet.energy=0;f.observe([3],false,'!なでる');assert.equal(f.pet.pet.energy,20);
 f.observe([4],false,'これは !ごはん の説明');assert.equal(f.pet.lastAction,'レスで成長');f.observe([5],false,'!ごはん偽');assert.equal(f.pet.lastAction,'レスで成長');
 f.observe(Array.from({length:200},(_,i)=>i+6),false,'!ごはん');assert.equal(f.pet.pet.hunger,100);assert.ok(f.pet.pet.energy>=0);const saved={...f.pet.pet};f.pet.setAllowed(false);f.observe([999],false,'!なでる');assert.deepEqual(f.pet.pet,saved);f.pet.close();
});
test('ホスト終了は許可だけ解除し、次の配信にも名前と成長を引き継ぐ',()=>{
 const f=fixture();f.pet.setName('まめ太');f.pet.setAllowed(true);f.observe([1,2]);f.host(false);assert.equal(f.pet.allowed,false);assert.equal(f.pet.pet.xp,2);assert.equal(f.pet.pet.name,'まめ太');f.host(true);assert.equal(f.pet.allowed,false);f.pet.setAllowed(true);f.observe([2,3]);assert.equal(f.pet.pet.xp,3);f.pet.close();
});
test('初めて使うまではファイルを作らず、正常終了時は保存待ちを完了できる',async t=>{
 const file=temp(t),f=fixture();await f.pet.initialize(file);f.observe([1,2],true);await f.pet.flush();assert.equal(fs.existsSync(file),false);f.pet.setAllowed(true);f.observe([3]);f.pet.close();await f.pet.flush();assert.equal(JSON.parse(fs.readFileSync(file)).xp,1);assert.equal(validData(JSON.parse(fs.readFileSync(file))),true);
});
test('成長と重複記録を同じファイルへ保存し、再起動後の板全体で再加算しない',async t=>{
 const file=temp(t),f=fixture();await f.pet.initialize(file);f.pet.setAllowed(true);f.observe([1,2,3],true);f.observe([4,5]);f.pet.setName('引継ぎ');await f.pet.flush();f.pet.close();
 const next=fixture();await next.pet.initialize(file);assert.equal(next.pet.allowed,false);assert.equal(next.pet.pet.xp,2);assert.equal(next.pet.pet.name,'引継ぎ');next.pet.setAllowed(true);
 next.pet.observe({info:{feed:true},responses:[{number:1,sourceUrl:info.url,sourceNumber:5},{number:2,sourceUrl:info.url,sourceNumber:6}]});assert.equal(next.pet.pet.xp,3);next.pet.close();await next.pet.flush();
});
test('同時保存中の追加レスも順番を保って最新まで書き、古い保存で戻さない',async t=>{
 const file=temp(t),{atomicWriteJson}=require('../server/json-store');let release,writes=0;const gate=new Promise(r=>release=r);
 const f=fixture({write:async(p,data)=>{writes++;if(writes===1)await gate;return atomicWriteJson(p,data);}});await f.pet.initialize(file);f.pet.setAllowed(true);f.observe([1]);const one=f.pet.flush();f.observe([2]);const two=f.pet.flush();release();await Promise.all([one,two]);assert.equal(writes,2);assert.equal(JSON.parse(fs.readFileSync(file)).xp,2);f.pet.close();
});
test('保存失敗では育成を止めて内容を保持し、再試行で保存と重複記録を回復する',async t=>{
 const file=temp(t),{atomicWriteJson}=require('../server/json-store');let fail=true;const f=fixture({write:async(p,data)=>{if(fail)throw Error('保存失敗の模擬');return atomicWriteJson(p,data);}});await f.pet.initialize(file);f.pet.setAllowed(true);f.observe([1]);await assert.rejects(f.pet.flush());assert.equal(f.pet.allowed,false);assert.equal(f.pet.pet.xp,1);assert.ok(f.pet.error);fail=false;await f.pet.flush();assert.equal(f.pet.error,'');assert.equal(JSON.parse(fs.readFileSync(file)).xp,1);f.pet.setAllowed(true);f.observe([1]);assert.equal(f.pet.pet.xp,1);f.pet.close();await f.pet.flush();
});
test('壊れたデータを退避してから再開し、退避できない場合は元を上書きしない',async t=>{
 const file=temp(t);fs.writeFileSync(file,'{broken');const f=fixture();await f.pet.initialize(file);assert.equal(f.pet.blocked,false);assert.ok(fs.readdirSync(path.dirname(file)).some(x=>x.includes('.corrupt-')));f.pet.setAllowed(true);await f.pet.flush();assert.equal(JSON.parse(fs.readFileSync(file)).xp,0);f.pet.close();
 fs.writeFileSync(file,'{keep');const blocked=fixture({read:async()=>({found:false,corrupt:true,quarantined:null})});await blocked.pet.initialize(file);assert.equal(blocked.pet.blocked,true);assert.throws(()=>blocked.pet.setAllowed(true));await blocked.pet.flush();assert.equal(fs.readFileSync(file,'utf8'),'{keep');blocked.pet.close();
});
test('保存形式の名前・成長・重複区間を検証し、公開状態に本文や元URLを出さない',()=>{
 const f=fixture();f.pet.setAllowed(true);f.observe([1]);const data=f.pet.stored();assert.equal(validData(data),true);for(const bad of [{...data,xp:-1},{...data,hunger:101},{...data,name:''},{...data,tracker:{limited:false,threads:[{key:'bad',floor:0,ranges:[]}]}}])assert.equal(validData(bad),false);
 assert.throws(()=>f.pet.setName('あ'.repeat(17)));assert.throws(()=>f.pet.setName('改行\n'));const state=JSON.stringify(f.pet.snapshot());assert.ok(!state.includes('jpnkn'));assert.ok(!state.includes('レスの本文'));assert.ok(!state.includes('tracker'));f.pet.close();
});
test('公開側は成長・お世話・改名・許可変更を送れず、状態要求も制限する',()=>{
 const f=fixture();for(const action of ['allow','feed','rename','grow','reset'])f.pet.handle(f.ws,{action,value:999,name:'偽'});assert.equal(f.pet.allowed,false);assert.equal(f.pet.pet.xp,0);assert.equal(f.pet.pet.name,'おつまみっこ');f.messages.length=0;f.pet.handle(f.ws,{action:'state'});f.pet.handle(f.ws,{action:'state'});assert.equal(f.messages.length,1);f.advance();f.ws.bufferedAmount=200000;f.pet.handle(f.ws,{action:'state'});assert.equal(f.messages.length,1);f.pet.close();
});
test('育成管理IPCは本体専用で、表示窓は状態と通知だけを受け取る',async()=>{
 const handlers={},sent=[];let listener,subs=0;const server={ready:Promise.resolve(),getReplyPet:()=>({xp:1}),allowReplyPet:v=>({allowed:v}),renameReplyPet:v=>({name:v}),saveReplyPet:()=>({xp:1}),onReplyPet:cb=>{listener=cb;subs++;}};
 registerReplyPet({ipcMain:{handle:(k,v)=>handlers[k]=v},isMain:e=>e.main,isAppSender:e=>e.app,getServer:()=>server,mainWindow:{getMainWindow:()=>({isDestroyed:()=>false,webContents:{send:(...v)=>sent.push(v)}})},overlayManager:{sendToOverlay:(...v)=>sent.push(v)}});
 for(const key of ['allow','rename','save'])await assert.rejects(handlers['reply-pet-'+key]({app:true},true));await handlers['reply-pet-state']({app:true});await handlers['reply-pet-state']({app:true});assert.equal(subs,1);assert.equal((await handlers['reply-pet-rename']({main:true},'まめ')).name,'まめ');listener({kind:'change'});assert.equal(sent.length,2);
});

const test=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const os=require('os');const path=require('path');const net=require('net');const {spawn}=require('child_process');const WebSocket=require('ws');
const root=path.resolve(__dirname,'..');
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const port=s.address().port;await new Promise(r=>s.close(r));return port;}
function connect(port,role){return new Promise((resolve,reject)=>{const socket=new WebSocket(`ws://127.0.0.1:${port}`);const messages=[];socket.on('message',x=>messages.push(JSON.parse(x)));socket.on('error',reject);socket.on('open',()=>{socket.send(JSON.stringify({type:'join',roomId:'otsumamicast',role}));resolve({socket,messages});});});}
async function until(fn){const end=Date.now()+10000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out');}
test('real server on a custom port: profile, thumbnails, public/private API, WS updates', {timeout:20000}, async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ots-server-'));const port=await freePort();const origin=`http://127.0.0.1:${port}`;
 fs.mkdirSync(path.join(dir,'stamps','thumbs'),{recursive:true});
 fs.writeFileSync(path.join(dir,'stamps','thumbs','s_1.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=','base64'));
 fs.writeFileSync(path.join(dir,'stamp-list.json'),JSON.stringify({version:1,stamps:[{id:'s_1',url:'/stamps/s_1.png',thumbUrl:'/stamps/thumbs/s_1.png',category:[],addedIp:'PRIVATE_IP',sourceUrl:'PRIVATE_SOURCE'}]}));
 let output='';const child=spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,PORT:String(port),HOST:'127.0.0.1',OTS_USER_DATA:dir},windowsHide:true});child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);t.after(()=>child.kill());
 await until(async()=>{if(child.exitCode!==null)throw Error(output);try{return (await fetch(origin+'/')).ok&&/自分用の入口/.test(output);}catch{return false;}});
 const localPort=Number(output.match(/自分用の入口: http:\/\/127\.0\.0\.1:(\d+)/)[1]);assert.notEqual(localPort,port);
 const local=`http://127.0.0.1:${localPort}`;
 // 表の入口：リスナーの画面・スタンプ・公開 API だけ。配信者用の画面や設定は「無い」と答える
 for (const p of ['/stamp-monitor.html','/overlay.html','/stream.html','/video.html','/indexbackup.html','/api/profile-config','/api/stamp-config','/api/vcast-config','/api/upnp/ip','/api/yp','/admin-tab.html']) assert.equal((await fetch(origin+p)).status,404,p);
 assert.equal((await fetch(origin+'/api/public/ohinerimaki-config',{method:'POST'})).status,404);
 for (const p of ['/','/profile-tab.html','/js/websocket.js','/css/style.css']) assert.equal((await fetch(origin+p)).status,200,p);
 assert.equal((await fetch(local+'/overlay.html')).status,200);assert.equal((await fetch(local+'/admin-tab.html')).status,200);
 // 表の入口の '/' はリスナー用の参加画面、自分用の入口の '/' は配信者の画面
 const publicTop=await (await fetch(origin+'/')).text();assert.match(publicTop,/参加する/);assert.doesNotMatch(publicTop,/hostConnectionLine/);
 assert.match(await (await fetch(origin+'/index.html')).text(),/参加する/);
 assert.match(await (await fetch(local+'/')).text(),/hostConnectionLine/);
 assert.equal((await fetch(origin+'/stamps/thumbs/s_1.png')).status,200);
 const thumb=await fetch(origin+'/stamps/thumbs/s_1.png');assert.equal(thumb.headers.get('x-content-type-options'),'nosniff');assert.match(thumb.headers.get('content-security-policy'),/^sandbox;/);
 assert.equal((await fetch(origin+'/stamp-config.json')).status,404);
 assert.equal((await fetch(local+'/api/stamp-config/save-all',{method:'POST',headers:{Origin:'http://evil.test','Content-Type':'application/json'},body:'{}'})).status,403);
 const publicRes=await fetch(origin+'/api/public/ohinerimaki-config');assert.equal(publicRes.headers.get('access-control-allow-origin'),'*');assert.ok((await publicRes.json()).config.links);
 let response=await fetch(local+'/api/profile-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profile:{name:'fixture',nickname:'nick',links:[],freeFormItems:[]},features:{stamps:true},bannedIps:['PRIVATE_BAN']})});assert.equal(response.status,200);
 assert.equal((await (await fetch(local+'/api/profile-config')).json()).config.bannedIps,undefined);
 // 配信者になれるのは自分用の入口（127.0.0.1 の別ポート）だけ。表の入口からはこのPCでも配信者になれない
 const fake=await connect(port,'host');t.after(()=>fake.socket.terminate());await until(()=>fake.messages.some(x=>x.type==='joined'));assert.equal(fake.messages.find(x=>x.type==='joined').role,'viewer');fake.socket.terminate();
 const host=await connect(localPort,'host');t.after(()=>host.socket.terminate());await until(()=>host.messages.some(x=>x.type==='joined'));assert.equal(host.messages.find(x=>x.type==='joined').role,'host');
 const viewer=await connect(port,'viewer');t.after(()=>viewer.socket.terminate());await until(()=>viewer.messages.some(x=>x.type==='profile-config-sync'));
 const profile=viewer.messages.find(x=>x.type==='profile-config-sync');assert.equal(profile.config.profile.nickname,'nick');assert.equal(profile.config.bannedIps,undefined);
 const stamps=viewer.messages.find(x=>x.type==='stamp-list');assert.equal(stamps.stamps[0].addedIp,undefined);assert.equal(stamps.stamps[0].sourceUrl,undefined);
 host.socket.send(JSON.stringify({type:'profile-config-updated',config:{profile:{name:'partial'}}}));await until(()=>viewer.messages.some(x=>x.type==='profile-config-updated'));assert.deepEqual(viewer.messages.find(x=>x.type==='profile-config-updated').config.profile.links,[]);
 const before=viewer.messages.filter(x=>x.type==='stamp-list').length;viewer.socket.send(JSON.stringify({type:'stamp',payload:{filename:'/stamps/s_1.png'}}));await until(()=>host.messages.some(x=>x.type==='stamp'));assert.equal(viewer.messages.filter(x=>x.type==='stamp-list').length,before);
 host.socket.send(JSON.stringify({type:'register',role:'host'}));await until(()=>host.messages.some(x=>x.type==='registered'));assert.equal(host.messages.find(x=>x.type==='registered').role,'host');
 host.socket.close();await until(()=>viewer.messages.some(x=>x.type==='roomClosed'));
 // 表の入口：1通が大きすぎる（256KB 超）と、受け取りきる前に切る
 {const big=new WebSocket(`ws://127.0.0.1:${port}`);const code=await new Promise((resolve)=>{big.on('open',()=>big.send('x'.repeat(300*1024)));big.on('close',(c)=>resolve(c));big.on('error',()=>{});});assert.equal(code,1009);}
 // 表の入口：同じアドレスからの接続は 10 本まで
 {const sockets=[];t.after(()=>sockets.forEach(s=>s.terminate()));
  // すでに繋いでいるリスナー（viewer）も数に入る。断られるまで繋いで、何本目で断られたかを見る
  const tryOpen=()=>new Promise((resolve)=>{const s=new WebSocket(`ws://127.0.0.1:${port}`);s.on('unexpected-response',(req,res)=>resolve(res.statusCode));s.on('open',()=>{sockets.push(s);resolve('open');});s.on('error',()=>{});});
  let status='open';while(status==='open'&&sockets.length<20){status=await tryOpen();await new Promise(r=>setTimeout(r,30));}
  assert.equal(status,429);assert.equal(sockets.length+1,10);
  // 自分用の入口には数の制限をかけない
  const own=new WebSocket(`ws://127.0.0.1:${localPort}`);sockets.push(own);await new Promise((resolve,reject)=>{own.on('open',resolve);own.on('error',reject);});}
});

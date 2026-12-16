const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const {EventEmitter}=require('node:events');
const motion=require('../public/js/vcast-motion');
function speakerFixture(){
 const events=[],audios=[],utterances=[];let heartbeat;
 class Audio {constructor(){this.listeners={};audios.push(this);}addEventListener(name,fn){this.listeners[name]=fn;}emit(name){this.listeners[name]?.();}play(){return Promise.resolve();}pause(){this.emit('pause');}removeAttribute(){}}
 class Utterance {constructor(text){this.text=text;utterances.push(this);}}
 const context={module:{exports:{}},window:{speechSynthesis:{speak(){},cancel(){},getVoices(){return [];}}},Audio,SpeechSynthesisUtterance:Utterance,Blob,URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL(){}},setTimeout:()=>1,clearTimeout(){},setInterval:fn=>{heartbeat=fn;return 2;},clearInterval(){heartbeat=null;},console};
 const source=fs.readFileSync(path.join(__dirname,'../public/js/res-viewer/speaker.js'),'utf8').replace(/import .*?;\s*/, 'const speedScale=()=>1,webSpeechRate=()=>1;\n').replaceAll('export ','');
 vm.runInNewContext(source+'\nmodule.exports={Speaker,playSound};',context);
 const {Speaker,playSound}=context.module.exports;const speaker=new Speaker({setReadingActive:active=>events.push(active)},()=>{});
 return {speaker,playSound,events,audios,utterances,pulse:()=>heartbeat?.()};
}
test('口パクの入力元を切り替えても、音声モーションのマイク入力は維持する',()=>{
 const config={enabled:true,micAnimation:'none',mouth:{frames:[{}],source:'reading'}};
 assert.equal(motion.enabled(config),false);assert.equal(motion.mouthActive(config,true,false),false);assert.equal(motion.mouthActive(config,false,true),true);
 assert.equal(motion.enabled({...config,micAnimation:'rock'}),true);
 assert.equal(motion.mouthActive({...config,mouth:{source:'mic'}},false,true),false);
});
test('WAVは実際の再生中だけ通知し、着信音・待機・終了・中断では口パクを停止する',async()=>{
 const f=speakerFixture();const promise=f.speaker.playWav(new Uint8Array(2),100,0,()=>{});assert.deepEqual(f.events,[]);
 const audio=f.audios[0];audio.emit('playing');assert.equal(f.events.at(-1),true);f.pulse();assert.equal(f.events.at(-1),true);
 audio.emit('waiting');assert.equal(f.events.at(-1),false);audio.emit('playing');assert.equal(f.events.at(-1),true);
 audio.emit('ended');await promise;assert.equal(f.events.at(-1),false);
 const next=f.speaker.playWav(new Uint8Array(2),100,0,()=>{});f.audios[1].emit('playing');f.speaker.cancel();await next;assert.equal(f.events.at(-1),false);
 const count=f.events.length;f.audios[1].emit('playing');assert.equal(f.events.length,count);
 const sound=f.playSound('sound1',100);f.audios[2].emit('ended');await sound;assert.equal(f.events.length,count);
});
test('Windowsの声も開始・一時停止・再開・終了に連動し、音量ゼロなら反応しない',async()=>{
 const f=speakerFixture();const promise=f.speaker.speakWindows('テスト',{lang:'ja-JP'},100,0,0,()=>{});
 assert.deepEqual(f.events,[]);const utterance=f.utterances[0];utterance.onstart();assert.equal(f.events.at(-1),true);
 utterance.onpause();assert.equal(f.events.at(-1),false);utterance.onresume();assert.equal(f.events.at(-1),true);utterance.onend();await promise;assert.equal(f.events.at(-1),false);
 const mute=f.speaker.speakWindows('無音',{},0,0,0,()=>{});f.utterances[1].onstart();assert.equal(f.events.at(-1),false);f.utterances[1].onend();await mute;
});
test('読み上げ状態はレス欄の持ち主だけが開始でき、終了・画面移動・期限切れで解除する',()=>{
 const {registerReadingSignal}=require('../ipc/vcast-reading-signal');
 const on={},handles={},events=[];let timeout;
 const signal=registerReadingSignal({ipcMain:{on:(n,f)=>on[n]=f,handle:(n,f)=>handles[n]=f},isReader:e=>e.trusted,isOwner:e=>e.owner,isAppSender:e=>e.trusted,send:s=>events.push(s.active),setTimer:fn=>{timeout=fn;return 1;},clearTimer(){}});
 const main=new EventEmitter(),other=new EventEmitter();const notify=(sender,active,owner=true,trusted=true)=>on['vcast-reading-active']({sender,owner,trusted},active);
 notify(other,true,false);notify(other,true,true,false);assert.deepEqual(events,[]);
 notify(main,true);notify(other,false);assert.equal(signal.state().active,true);
 notify(main,true);assert.deepEqual(events,[true]);main.emit('did-start-navigation',{},'http://local/frame',false,false);assert.equal(signal.state().active,true);main.emit('did-start-navigation',{},'http://local/#part',true,true);assert.equal(signal.state().active,true);main.emit('did-start-navigation');assert.equal(signal.state().active,false);
 notify(main,true);timeout();assert.equal(signal.state().active,false);
 notify(main,true);notify(other,true);notify(main,false);assert.equal(signal.state().active,true);other.emit('destroyed');assert.equal(signal.state().active,false);
 assert.throws(()=>handles['vcast-reading-state']({trusted:false}));
});

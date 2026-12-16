const test = require('node:test');
const assert = require('node:assert/strict');
const {registerIndicatorControls} = require('../ipc/indicator-handlers');

test('背景は保存し、描くときだけ通常表示でも入力を取り、表示部からは設定を変えられない', () => {
  const handlers = {}, clicks = [], messages = [], saved = [];
  registerIndicatorControls({
    ipcMain:{handle:(channel,handler)=>{handlers[channel]=handler;}},
    isIndicator:event=>event.type==='indicator',isDisplay:event=>event.type==='display',
    overlayManager:{setClickThrough:flag=>clicks.push(flag),sendToDisplay:(...args)=>messages.push(args)},
    settings:{readSettings:()=>({overlayBackground:'corners'}),writeSettings:(_,patch)=>saved.push(patch)},
    settingsDir:()=>'.'
  });
  const indicator={type:'indicator'}, display={type:'display'};
  const set=handlers['indicator-controls-set'];
  assert.equal(handlers['indicator-controls-state'](indicator).background,'corners');
  assert.throws(()=>set(display,'background','plain'));
  assert.throws(()=>set(indicator,'background','other'));
  set(indicator,'setup',false);
  set(indicator,'drawing',true);
  set(indicator,'drawing',false);
  assert.deepEqual(clicks,[true,false,true]);
  const hover=handlers['overlay-control-hover'];
  hover(indicator,'topic',true);
  hover(display,'topic',true);
  hover(display,'text',true);
  hover(display,'topic',false);
  hover(display,'text',false);
  assert.deepEqual(clicks,[true,false,true,false,false,false,true]);
  assert.throws(()=>set(indicator,'background','showy'));
  assert.throws(()=>set(indicator,'backgroundTransparency',101));
  assert.throws(()=>set(indicator,'backgroundColor','red'));
  set(indicator,'background','custom');
  set(indicator,'backgroundColor','#123456');
  set(indicator,'backgroundTransparency',45);
  set(indicator,'backgroundShape','square');
  assert.throws(()=>set(indicator,'backgroundPattern','outline'));
  assert.throws(()=>set(indicator,'backgroundOutline','true'));
  for (const value of ['check','stripe','dots','diamond','grid']) set(indicator,'backgroundPattern',value);
  set(indicator,'backgroundOutline',true);
  assert.deepEqual(saved.at(-1),{overlayBackground:'custom',overlayBackgroundStyle:{
    backgroundColor:'#123456',backgroundTransparency:45,backgroundShape:'square',
    backgroundPattern:'grid',backgroundOutline:true
  }});
  assert.equal(messages.at(-1)[1].backgroundPattern,'grid');
});

test('以前のチェック・格子はパターンへ移し、以前の縁取りは独立して引き継ぐ', () => {
  for (const [old, pattern, outline] of [['check', 'check', false], ['grid', 'grid', false], ['outline', 'none', true]]) {
    const handlers = {};
    registerIndicatorControls({
      ipcMain:{handle:(key,fn)=>{handlers[key]=fn;}},
      isIndicator:()=>true, isDisplay:()=>false,
      settings:{readSettings:()=>({overlayBackground:'custom',overlayBackgroundStyle:{backgroundFrame:old}})},
      settingsDir:()=>'.'
    });
    const snapshot = handlers['indicator-controls-state']({});
    assert.equal(snapshot.backgroundPattern,pattern);
    assert.equal(snapshot.backgroundOutline,outline);
  }
});

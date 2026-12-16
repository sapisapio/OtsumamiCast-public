const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const motion = require('../public/js/vcast-motion');

test('音量・感度・しきい値はメーターと反応で同じ目盛りを使う', () => {
  assert.equal(motion.level(50, { voiceThreshold: 50 }).active, false);
  assert.equal(motion.level(51, { voiceThreshold: 50 }).active, true);
  const low = motion.level(30, { voiceSensitivity: 50, voiceThreshold: 50 });
  const high = motion.level(30, { voiceSensitivity: 75, voiceThreshold: 50 });
  assert.equal(low.active, false); assert.equal(high.active, true);
  assert.equal(high.value, 60); assert.equal(high.percent, 60 / 255 * 100);
  assert.equal(high.thresholdPercent, 50 / 255 * 100);
  assert.equal(motion.level(255, { voiceSensitivity: 100 }).percent, 100);
  assert.equal(motion.enabled({ enabled: true, voiceReaction: true, micAnimation: 'none' }), false);
  assert.equal(motion.enabled({ enabled: true, voiceReaction: false, micAnimation: 'jump' }), true);
});

test('音声反応の選択でマイクを開始し、なし・表示停止で解放して効果を消す', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/overlay.js'), 'utf8');
  const element = () => ({ style: { setProperty() {} }, classList: { add(){}, remove(){}, toggle(){} } });
  let stopped = 0, closed = 0, average = 100;
  const image = element(), avatar = element();
  class Context {
    createMediaStreamSource() { return { connect(){} }; }
    createAnalyser() { return { frequencyBinCount: 8, getByteFrequencyData(data){ data.fill(average); } }; }
    close() { closed++; }
  }
  const context = vm.createContext({ VcastMotion: motion, vcastAvatar: avatar, vcastAvatarImage: image,
    vcastMicActive:false, vcastReadingActive:false, updateVcastMouth(){}, vcastFace: {configure(){},setSpeaking(){}}, vcastConfig: null, vcastMicStream: null, vcastMicAnalyzer: null, vcastMicAnimationId: null,
    vcastMicRequestId: 0, vcastMicDeviceId: null, vcastMicRippleAt: 0,
    window: { AudioContext: Context, dispatchEvent(){} }, Event: class {}, navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop(){ stopped++; } }] }) } },
    requestAnimationFrame: () => 1, cancelAnimationFrame(){}, performance: { now: () => 150 }, console });
  vm.runInContext(source.slice(source.indexOf('function updateVcastConfig('), source.indexOf('\n}', source.indexOf('function loopVcastMic(')) + 2), context);
  const config = { enabled: true, avatarImage: '/images/vcast-avatar.png', voiceReaction: false, micAnimation: 'jump', voiceThreshold: 50 };
  context.updateVcastConfig(config); await new Promise(setImmediate);
  assert.match(image.style.transform, /translateY/);
  average = 20; context.loopVcastMic(); assert.equal(image.style.transform, '');
  average = 100;
  for (const kind of ['squash', 'sway', 'tremble', 'jump', 'stretch', 'rock']) {
    context.updateVcastConfig({ ...config, micAnimation: kind }); context.loopVcastMic();
    assert.ok(image.style.transform, kind); assert.doesNotMatch(image.style.transform, /NaN/);
  }
  context.updateVcastConfig({ ...config, micAnimation: 'glow' }); context.loopVcastMic();
  assert.match(avatar.style.filter, /drop-shadow/);
  context.updateVcastConfig({ ...config, micAnimation: 'none', voiceReaction: true });
  assert.equal(stopped, 1); assert.equal(closed, 1); assert.equal(avatar.style.filter, ''); assert.equal(image.style.transform, '');
  context.updateVcastConfig({ ...config, enabled: false });
  assert.equal(stopped, 1);
  assert.equal(avatar.style.display, 'none');
});

test('古い音声ON/OFFが残った設定を再読込してもアニメーションの選択を優先する', async () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ots-vcast-'));
  const file = path.join(dir, 'vcast.json');
  const Config = require('../server/vcast-config');
  fs.writeFileSync(file, JSON.stringify({ voiceReaction: false, micAnimation: 'stretch' }));
  const config = new Config(file); await config.initialize();
  assert.equal(config.getAll().voiceReaction, true);
  await config.update({ micAnimation: 'none', voiceReaction: true });
  const next = new Config(file); await next.initialize();
  assert.equal(next.getAll().voiceReaction, false);
});

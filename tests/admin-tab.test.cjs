const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('管理タブは配信者の画面だけにあり、リスナーの画面には出ない', () => {
  assert.match(read('public/index.html'), /data-tab="admin"/);
  assert.match(read('public/index.html'), /id="tab-admin"/);
  assert.doesNotMatch(read('public/listener.html'), /admin/);
  assert.doesNotMatch(read('server/public-gate.js'), /admin-tab\.html/);
});

test('プロフィールには使うタブ・招待リンク・BANの欄が残っていない', () => {
  const html = read('public/profile-tab.html');
  for (const id of ['toggleOtsumami', 'inviteLinkInput', 'banIpInput', 'banList']) assert.doesNotMatch(html, new RegExp(id));
  const admin = read('public/admin-tab.html');
  assert.doesNotMatch(admin, /お試し機能|trialFeatures/);
  for (const id of ['inviteLinkInput', 'banIpInput', 'banList']) assert.match(admin, new RegExp(`id="${id}"`));
  assert.doesNotMatch(admin, /data-feature|各項目のON\/OFF/);
  const featureHeader = read('public/js/tabs/tab-feature.js');
  assert.ok(featureHeader.includes("input.setAttribute('role', 'switch')"));
  assert.ok(featureHeader.includes("saved ? '有効' : '無効'"));
});

test('プロフィールの保存は、機能設定を送らない', async () => {
  const source = read('public/js/tabs/profile-tab-init.js');
  const save = source.slice(source.indexOf('async function saveProfile()'), source.indexOf('function broadcastProfileUpdate('));
  const posted = [];
  const saved = { profile: false, otsumami: false, stamps: true, ohinerimaki: true, vcast: false };
  const context = {
    console: { warn() {}, log() {}, error() {} },
    window: { state: { role: 'host' }, showToast() {} },
    document: { getElementById: () => null },
    collectFreeFormItemsFromUI: () => [],
    updateTabStates() {},
    broadcastProfileUpdate() {},
    currentProfileConfig: null,
    fetch: async (url, options) => {
      if (options?.method === 'POST') { posted.push(JSON.parse(options.body)); return { json: async () => ({ success: true }) }; }
      return { json: async () => ({ success: true, config: { profile: { links: [], photo: '' }, features: saved } }) };
    }
  };
  vm.createContext(context);
  vm.runInContext(`${save}; this.save = saveProfile;`, context);
  await context.save();
  assert.equal(posted.length, 1);
  assert.equal(Object.hasOwn(posted[0], 'features'), false);
});

test('各タブでの機能設定は、指定した1項目だけを変更する', async () => {
  const ProfileConfig = require('../server/profile-config');
  const config = new ProfileConfig('未使用');
  config.save = async () => {};
  const before = config.getAll();
  const features = await config.setFeature('otsumami', false);
  assert.deepEqual(features, { ...before.features, otsumami:false });
  assert.equal(config.getAll().profile, before.profile);
  assert.equal(config.getAll().bannedIps, before.bannedIps);
  await assert.rejects(config.setFeature('__proto__', true));
  await assert.rejects(config.setFeature('topics', 'on'));
});

test('旧Vcastの表示がオフなら引き継ぎ、以後は機能のチェックで切り替える', async () => {
  const ProfileConfig = require('../server/profile-config');
  const config = new ProfileConfig('未使用');
  config.save = async () => {};
  config.getAll().features.vcast = true;
  assert.equal(config.isVcastEnabled(false), false);
  await config.migrateVcastFeature(false);
  assert.equal(config.getAll().features.vcast, false);
  await config.setFeature('vcast', true);
  await config.migrateVcastFeature(false);
  assert.equal(config.isVcastEnabled(false), true);
});

test('旧お試し設定の話題を通常設定へ移行し、変更済みの選択を優先する', async () => {
  const ProfileConfig = require('../server/profile-config');
  const config = new ProfileConfig('未使用');
  let saves = 0;
  config.save = async () => { saves++; };
  await config.migrateTopicFeature(false);
  assert.equal(saves, 0);
  await config.migrateTopicFeature(true);
  assert.equal(config.getAll().features.topics, true);
  assert.equal(saves, 1);
  config.getAll().features.topics = false;
  await config.migrateTopicFeature(true);
  assert.equal(config.getAll().features.topics, false);
  assert.equal(saves, 1);
});

test('リスナーアバターの独立タブは見送り中で、瞬きと口パクはVcast最下部で折りたたむ', () => {
  const vcast = read('public/vcast-tab.html');
  assert.doesNotMatch(vcast, /id="(?:listenerAvatarsAllowed|vcastEnabled)"/);
  assert.doesNotMatch(vcast, /この機能はホストのみ設定できます/);
  assert.match(read('public/css/vcast-expression.css'), /#vcastExpressionSettings[^}]*border-top/);
  assert.match(read('public/avatars-tab.html'), /id="listenerAvatarsAllowed"/);
  assert.match(read('public/index.html'), /data-tab="avatars"/);
  assert.match(read('public/js/tabs/tab-manager.js'), /const SHELVED_TABS = \[[^\]]*'avatars'/);
  assert.doesNotMatch(read('public/listener.html'), /id="(?:listenerAvatarsPanel|vcastControlPanel)"/);
  assert.equal(require('../server/public-gate').isListenerPath('/avatars-tab.html'), false);
  assert.ok(vcast.indexOf('id="vcastExpressionSettings"') > vcast.indexOf('id="vcastPosition"'));
  assert.match(vcast, /<details class="form-group" id="vcastExpressionSettings">/);
});

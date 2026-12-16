const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const source = fs.readFileSync(path.join(__dirname, '../public/js/stamp-view-preferences.js'), 'utf8');
const api = () => import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('静止画モードは配信者の設定に従い、ホバー拡大は自分の選択だけで決まる', async () => {
  const { stampViewConfig, saveStampViewPreference } = await api();
  const values = new Map(), prefs = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const host = { staticThumbnailPreview: false, thumbnailHoverZoom: true, listenerAddPermission: 'host-only' };
  assert.deepEqual(stampViewConfig(host, prefs, false), { ...host, thumbnailHoverZoom: false }, '配信者の拡大はリスナーの初期値にしない');
  saveStampViewPreference('thumbnailHoverZoom', true, prefs);
  assert.equal(stampViewConfig({ ...host, thumbnailHoverZoom: false }, prefs, false).thumbnailHoverZoom, true, '自分で入れたら配信者が切でも拡大する');
  values.clear();
  saveStampViewPreference('staticThumbnailPreview', true, prefs);
  assert.equal(values.size, 0, '負荷軽減はリスナー個人の設定に保存できない');
  values.set('listener-stamp-view-staticThumbnailPreview', 'true');
  saveStampViewPreference('thumbnailHoverZoom', false, prefs);
  const viewer = stampViewConfig(host, prefs, false);
  assert.equal(viewer.staticThumbnailPreview, false); assert.equal(viewer.thumbnailHoverZoom, false);
  assert.equal(viewer.listenerAddPermission, 'host-only');
  assert.equal(host.staticThumbnailPreview, false); assert.equal(host.thumbnailHoverZoom, true);
  values.set('listener-stamp-view-staticThumbnailPreview', 'false');
  assert.equal(stampViewConfig({ ...host, staticThumbnailPreview: true }, prefs, false).staticThumbnailPreview, true);
  assert.equal(stampViewConfig(host, prefs, true), host, '本体ではホストの設定を使用する');
});

test('表示設定に管理権限のキーや不正な保存値を取り込まない', async () => {
  const { stampViewConfig, saveStampViewPreference } = await api();
  const values = new Map(), prefs = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  saveStampViewPreference('listenerAddPermission', true, prefs);
  assert.equal(values.size, 0);
  values.set('listener-stamp-view-staticThumbnailPreview', '不正');
  assert.equal(stampViewConfig({ staticThumbnailPreview: false }, prefs, false).staticThumbnailPreview, false);
});

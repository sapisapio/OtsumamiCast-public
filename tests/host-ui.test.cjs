// ホスト画面の総点検（0.2.29）で整理した所が戻っていないかを確かめる
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const pub = (...p) => path.join(__dirname, '..', 'public', ...p);
const read = (...p) => fs.readFileSync(pub(...p), 'utf8');

test('配信者のアプリの index.html には埋め込みのスクリプトが無く、古い控えのページも無い', () => {
  const html = read('index.html');
  assert.ok(!/<script>(?!<\/script>)/.test(html), '埋め込みの <script> がある');
  assert.ok(!fs.existsSync(pub('indexbackup.html')));
});

test('配信者・リスナーの切り替えボタンの名残（モード切替の知らせ・ホスト中の警告）が無い', () => {
  const js = read('js', 'ui', 'role-switcher.js');
  assert.ok(!js.includes('モード切替'));
  assert.ok(!js.includes('ブラウザで開く'));
  assert.ok(!js.includes('hostBtn'));
});

test('配信者はオフのタブも開ける', () => {
  assert.match(read('js', 'tabs', 'profile-tab-ui.js'), /tab.disabled = !window.electronAPI && !enabled/);
});

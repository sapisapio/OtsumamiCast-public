// リスナー画面の総点検（0.2.28）：リスナーに配信者向けの言葉や押せない部品を見せないこと
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');

test('リスナー画面は使われていないタブと配信者向けの状態表示を隠す', () => {
  const html = read('listener.html');
  assert.match(html, /\.tabs \.tab:disabled \{ display: none; \}/);
  assert.match(html, /#statusBar \{ display: none; \}/);
});

test('リスナーに見える説明・知らせに「ホスト」という言葉を使わない', () => {
  const viewer = read('otsumami-tab.html').split('<!-- リスナー。')[1];
  assert.doesNotMatch(viewer, /ホスト/);
  // リスナーの動画タブは YouTube を読み込まない（題名だけ）
  assert.doesNotMatch(read('otsumami-tab.html') + read('listener.html'), /youtube\.com|iframe_api/);
  const ohineri = read('ohinerimaki-tab.html').split('<!-- ホスト専用：リンク設定 -->')[0];
  assert.doesNotMatch(ohineri.replace(/<!--[\s\S]*?-->/g, ''), /ホスト/);
  const page = read('js/listener-page.js').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(page.match(/'[^']*'/g).join(''), /ホスト/);
  assert.doesNotMatch(read('js/websocket.js'), /ホストによりBAN|ホストから同期情報/);
});

test('リスナーのプロフィールには入力例を出さず、スタンプ追加の欄は追加の可否で出し分ける', () => {
  assert.match(read('profile-tab.html'), /#tab-profile\.viewer-mode :is\(input, textarea\)::placeholder \{ color: transparent; \}/);
  const stamps = read('js/tabs/stamps-tab-init.js');
  assert.match(stamps, /for \(const id of \['stampUrlAddRow', 'stampUrlHelpText'\]\) \{[^}]*node\.hidden = !canAdd/);
  // ファイルからの追加は本体だけ。リスナーにも配る画面の部品には、ファイル選択を書かない（隠すだけにしない）
  const tab = read('stamps-tab.html');
  assert.doesNotMatch(tab, /type="file"|pick-file/);
  assert.match(stamps, /function ensureLocalFileButton\(\) \{\s*if \(!window\.electronAPI\?\.stampAdmin\?\.add/);
  // ホスト設定は配信者だけ
  assert.match(tab, /id="stampSettingsToggleBtn"[^>]*data-stamp-host-only hidden>ホスト設定/);
});

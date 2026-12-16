// リスナー画面のスマホ表示（0.2.39）：幅390pxほどでも、タブが画面の外へ押し出されず、右へはみ出さないこと
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');

test('レス遊びの欄は1つの入れ物にまとめ、スマホでは横に並べて送る', () => {
  const html = read('listener.html');
  const box = html.split('<div id="listenerGames" class="listener-games">')[1].split('<div id="tabArea">')[0];
  for (const id of ['replyLotteryPanel', 'replySlotPanel', 'replyPetPanel', 'listenerPollPanel', 'topicGachaPanel', 'expeditionPanel']) {
    assert.match(box, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /#listenerGames:not\(:has\(> :not\(\[hidden\]\)\)\) \{ display: none; \}/);
  const narrow = html.split('@media (max-width: 600px) {')[1];
  assert.match(narrow, /#listenerGames \{ flex-wrap: nowrap; overflow-x: auto;/);
  assert.match(narrow, /\.tabs \.tab \{ flex: 0 0 auto; white-space: nowrap;/);
  // 各欄の外側の余白は入れ物が持つ（配信の画面の部品と同じCSSなので、リスナー専用の余白を個別に持たない）
  for (const file of ['expedition', 'reply-lottery', 'reply-pet', 'reply-slot']) {
    assert.doesNotMatch(read(`css/${file}.css`), /Panel \{ margin: 12px; \}/, file);
  }
});

test('プロフィールは狭い画面で1列になり、写真を上に置く', () => {
  const narrow = read('profile-tab.html').split('@media (max-width: 600px) {')[1];
  assert.match(narrow, /#tab-profile \.profile-card \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(narrow, /#tab-profile \.photo-area \{ order: -1;/);
});

test('説明文の字下げは狭い画面で外し、マウス専用の設定は指の画面で出さない', () => {
  const css = read('css/style.css');
  assert.match(css, /@media \(max-width: 600px\) \{\s*\.small-text \{ margin-left: 0; \}/);
  assert.match(css, /@media \(hover: none\) \{\s*\.hover-only \{ display: none; \}/);
  assert.match(read('stamps-tab.html'), /<div class="[^"]*\bhover-only\b[^"]*">(?:(?!<\/div>)[\s\S])*<input type="checkbox" id="thumbnailHoverZoom">/);
});

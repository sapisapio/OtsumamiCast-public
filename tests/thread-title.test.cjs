const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const load = () => import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(root, 'public/js/res-viewer/thread-title.js'))).toString('base64'));

test('スレ立ての下書きは、前のスレタイの最後の数字に1を足す', async () => {
  const { nextThreadTitle } = await load();
  assert.equal(nextThreadTitle('さぴおスレ12'), 'さぴおスレ13');
  assert.equal(nextThreadTitle('さぴおスレ9'), 'さぴおスレ10');
  assert.equal(nextThreadTitle('【雑談】さぴお Part5【まったり】'), '【雑談】さぴお Part6【まったり】');
  // 全角は全角のまま、頭の0は桁数を保つ
  assert.equal(nextThreadTitle('さぴおスレ１２'), 'さぴおスレ１３');
  assert.equal(nextThreadTitle('さぴおスレ００９'), 'さぴおスレ０１０');
  assert.equal(nextThreadTitle('さぴお009'), 'さぴお010');
  // 数字が複数あるときは最後のものだけ
  assert.equal(nextThreadTitle('2人で遊ぶスレ3'), '2人で遊ぶスレ4');
});

test('数字の無いスレタイ（ネタのスレタイ）や不正な値は下書きを作らない', async () => {
  const { nextThreadTitle } = await load();
  assert.equal(nextThreadTitle('今日もゆるゆる'), null);
  assert.equal(nextThreadTitle(''), null);
  assert.equal(nextThreadTitle(null), null);
  assert.equal(nextThreadTitle('長すぎる番号1234567890123456'), null);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('あそびタブは見送り中で、配信者にもリスナーにも表の入口を出さない', () => {
  assert.match(read('public/index.html'), /class="tab host-only-ui" data-tab="asobi"/);
  assert.match(read('public/index.html'), /id="tab-asobi"/);
  const tabManager = read('public/js/tabs/tab-manager.js');
  assert.match(tabManager, /const TAB_NAMES = \[[^\]]*'asobi'/);
  assert.match(tabManager, /const SHELVED_TABS = \[[^\]]*'asobi'/);
  assert.doesNotMatch(read('public/listener.html'), /asobi/);
  assert.doesNotMatch(read('server/public-gate.js'), /asobi/);
});

test('あそびに出すのはおつまみっこと遠征隊の管理だけ', () => {
  const asobi = read('public/asobi-tab.html');
  const stamps = read('public/stamps-tab.html');
  const shown = asobi.replace(/<template[\s\S]*?<\/template>/g, '');
  for (const id of ['replyPetHost', 'expeditionHost', 'replyPetAllowed', 'expeditionTrialEnabled']) assert.match(shown, new RegExp(`id="${id}"`));
  for (const id of ['replyLotteryHost', 'replySlotHost', 'breakNoticeHost', 'listenerPollHost']) {
    assert.match(asobi, new RegExp(`id="${id}"`));
    assert.doesNotMatch(shown, new RegExp(id));
    assert.doesNotMatch(stamps, new RegExp(id));
  }
  // お絵かきは独立タブに移動した。
  assert.doesNotMatch(stamps, /id="drawingHost"/);
  assert.match(read('public/drawing-tab.html'), /id="drawingHost"/);
  const init = read('public/js/tabs/asobi-tab-init.js');
  assert.doesNotMatch(init, /initReplyLottery|initReplySlot|initBreakNotice|initListenerPoll/);
  for (const fn of ['initReplyPet', 'initExpedition']) {
    assert.match(init, new RegExp(fn));
    assert.doesNotMatch(read('public/js/tabs/stamps-tab-init.js'), new RegExp(fn));
  }
});

test('話題・募集・投票・抽選は配信者専用の独立タブから使える', () => {
  for (const name of ['topics','matching','poll','drum']) {
    assert.match(read('public/index.html'), new RegExp(`class="tab host-only-ui" data-tab="${name}"`));
    assert.match(read('public/index.html'), new RegExp(`id="tab-${name}"`));
    assert.doesNotMatch(read('public/listener.html'), new RegExp(`data-tab="${name}"`));
    assert.equal(require('../server/public-gate').isListenerPath(`/${name}-tab.html`), false);
  }
  assert.match(read('public/topics-tab.html'), /id="topicGachaHost"/);
  assert.match(read('public/js/tabs/topics-tab-init.js'), /await initTopicGacha\(\)/);
  assert.doesNotMatch(read('public/asobi-tab.html'), /id="topicGachaHost"/);
  assert.doesNotMatch(read('public/listener.html'), /data-tab="topics"/);
  assert.equal(require('../server/public-gate').isListenerPath('/topics-tab.html'), false);
});

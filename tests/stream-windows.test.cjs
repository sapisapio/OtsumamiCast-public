const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const { normalizeStream } = require('../config/stream-settings');

const esm = (file) => import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(root, file))).toString('base64'));
const MIN = 60000;

test('countdown, stopwatch and pause keep time and ring once at zero', async () => {
  const t = await esm('public/js/stream/gadget-timer.js');
  const timer = t.createTimer({ mode: 'countdown', countdownMin: 1 });
  assert.equal(t.formatMs(t.read(timer, 0).ms), '01:00');
  t.start(timer, 0);
  assert.equal(t.formatMs(t.read(timer, 20000).ms), '00:40');
  t.pause(timer, 20000);
  assert.equal(t.formatMs(t.read(timer, 50000).ms), '00:40', 'paused time does not count');
  t.start(timer, 50000);
  const done = t.read(timer, 90000);
  assert.deepEqual([done.finished, done.alert], [true, 'alarm']);
  assert.equal(t.read(timer, 95000).alert, '', 'rings only once');
  t.start(timer, 100000); // 終わったあとに開始すると最初から
  assert.equal(t.formatMs(t.read(timer, 100000).ms), '01:00');

  const watch = t.createTimer({ mode: 'countup' });
  t.start(watch, 0);
  assert.equal(t.formatMs(t.read(watch, 3723000).ms), '1:02:03');
});

test('pomodoro alternates focus and breaks with a long break after the fourth focus', async () => {
  const t = await esm('public/js/stream/gadget-timer.js');
  const timer = t.createTimer({ mode: 'pomodoro', focusMin: 25, breakMin: 5, longBreakMin: 15 });
  t.start(timer, 0);
  assert.equal(t.read(timer, 0).label, 'FOCUS 1/4');
  const breakTime = t.read(timer, 25 * MIN);
  assert.deepEqual([breakTime.label, breakTime.alert], ['BREAK', 'chime']);
  assert.equal(t.read(timer, 30 * MIN).label, 'FOCUS 2/4');
  // 3回目と4回目の集中のあと
  assert.equal(t.read(timer, (30 * 3 + 25) * MIN).label, 'LONG BREAK');
  assert.equal(t.formatMs(t.read(timer, (30 * 3 + 25) * MIN + 1000).ms), '14:59');
});

test('alarm waits for the time of day and stays idle until started', async () => {
  const t = await esm('public/js/stream/gadget-timer.js');
  const timer = t.createTimer({ mode: 'alarm', alarmAt: '22:00' });
  const at = (h, m) => new Date(2026, 9, 25, h, m).getTime();
  assert.equal(t.read(timer, at(21, 0)).idle, true);
  t.start(timer, at(21, 0));
  assert.equal(t.formatMs(t.read(timer, at(21, 30)).ms), '30:00');
  assert.equal(t.read(timer, at(22, 0)).alert, 'alarm');
  // もう過ぎた時刻なら翌日
  const late = t.createTimer({ mode: 'alarm', alarmAt: '06:00' });
  t.start(late, at(21, 0));
  assert.equal(t.formatMs(t.read(late, at(21, 0)).ms), '9:00:00');
});

test('stream settings are clamped and only known effects, skins and keys are kept', () => {
  const value = normalizeStream({
    telop: { fontSize: 999, effect: 'evil', effectColor: 'red', background: 'washi', textColor: '#ABCDEF' },
    comments: { skin: 'rpg', count: 0, bgTransparency: 150, textColor: 'url(x)' },
    freeTelop: { text: 'x'.repeat(600) },
    timer: { alarmAt: '25:00', mode: 'pomodoro' },
    open: ['telop', 'evil', 'clock'],
    hotkeys: { enabled: true, keys: { stop: 'Control+Shift+F8', first: 'rm -rf', last: '' } }
  });
  assert.deepEqual([value.telop.fontSize, value.telop.effect, value.telop.effectColor, value.telop.background, value.telop.textColor],
    [200, 'standard', '', 'washi', '#ABCDEF']);
  assert.deepEqual([value.comments.skin, value.comments.count, value.comments.bgTransparency, value.comments.textColor], ['rpg', 1, 100, '']);
  assert.equal(normalizeStream({ comments: { textColor: '#ff4060' } }).comments.textColor, '#ff4060');
  assert.equal(value.freeTelop.text, '');
  assert.deepEqual([value.timer.alarmAt, value.timer.mode], ['22:00', 'pomodoro']);
  assert.deepEqual(value.open, ['telop', 'clock']);
  assert.deepEqual(value.hotkeys.keys, { stream: 'F2', stop: 'Control+Shift+F8', first: 'F9', prev: 'F10', next: 'F11', last: '' });
  assert.equal(normalizeStream(null).hotkeys.enabled, false, 'shortcut keys are off by default');
});

test('pressed keys become Electron accelerators', async () => {
  // stream-panel.js は他のモジュールを読み込むので、変換の関数だけを取り出して試す
  const source = fs.readFileSync(path.join(root, 'public/js/res-viewer/stream-panel.js'), 'utf8');
  const fn = /export function acceleratorFromEvent[\s\S]*?\r?\n}\r?\n/.exec(source)[0].replace('export ', '');
  const acceleratorFromEvent = new Function(`${fn}; return acceleratorFromEvent;`)();
  const key = (k, mods = {}) => acceleratorFromEvent({ key: k, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  assert.equal(key('F9'), 'F9');
  assert.equal(key('F12', { ctrlKey: true }), 'Control+F12');
  assert.equal(key('a', { ctrlKey: true, shiftKey: true }), 'Control+Shift+A');
  assert.equal(key('ArrowUp', { altKey: true }), 'Alt+Up');
  assert.equal(key('Control', { ctrlKey: true }), '');
  assert.equal(key('ä'), '');
});

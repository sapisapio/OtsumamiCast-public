const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { createRequire } = require('module');
const root = path.resolve(__dirname, '..');
const quiet = { log() {}, warn() {}, error() {} };

function load(file, dependencies = {}, globals = {}) {
  const filename = path.join(root, file);
  const localRequire = createRequire(filename);
  const context = { module: { exports: {} }, process, console: quiet, setTimeout, clearTimeout,
    require: (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : localRequire(name), ...globals };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return context.module.exports;
}
function timers() {
  const jobs = new Map(); let id = 0;
  return { jobs, setTimeout: (fn) => { jobs.set(++id, fn); return id; }, clearTimeout: (key) => jobs.delete(key),
    run() { const next = [...jobs.values()]; jobs.clear(); next.forEach((fn) => fn()); } };
}
function temp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ots-settings-safe-')); }
function esm(file) {
  return import(esmUrl(file));
}
function esmUrl(file) {
  const filename = path.join(root, file);
  const source = fs.readFileSync(filename, 'utf8').replace(/from '(\.[^']+)'/g, (_, relative) =>
    `from '${esmUrl(path.relative(root, path.resolve(path.dirname(filename), relative)))}'`);
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

test('壊れた設定は元の内容を退避してから保存する', () => {
  const settings = load('config/app-settings.js');
  for (const raw of ['{broken', '[]', 'null']) {
    const dir = temp(), target = path.join(dir, 'app-settings.json');
    fs.writeFileSync(target, raw);
    settings.writeSettings(dir, { port: 8123 });
    assert.equal(JSON.parse(fs.readFileSync(target)).port, 8123);
    const backup = fs.readdirSync(dir).find((name) => name.includes('.corrupt-'));
    assert.ok(backup);
    assert.equal(fs.readFileSync(path.join(dir, backup), 'utf8'), raw);
  }
});

test('設定を読めない場合や退避できない場合は元ファイルを上書きしない', () => {
  const dir = temp(), target = path.join(dir, 'app-settings.json');
  const raw = '{"port":8123,"prefs":{"theme":"dark"}}';
  fs.writeFileSync(target, raw);
  const unreadable = load('config/app-settings.js', { fs: { ...fs, readFileSync() { throw Object.assign(Error('locked'), { code: 'EACCES' }); } } });
  assert.throws(() => unreadable.writeSettings(dir, { port: 9000 }), /locked/);
  assert.equal(fs.readFileSync(target, 'utf8'), raw);
  fs.writeFileSync(target, '{broken');
  const noBackup = load('config/app-settings.js', { fs: { ...fs, copyFileSync() { throw Error('backup failed'); } } });
  assert.throws(() => noBackup.writeSettings(dir, { port: 9000 }), /backup failed/);
  assert.equal(fs.readFileSync(target, 'utf8'), '{broken');
});

test('連続した設定変更をまとめ、途中の別窓設定と終了直前の変更も残す', () => {
  const clock = timers(), dir = temp(); let writes = 0;
  const settings = load('config/app-settings.js', { fs: { ...fs, renameSync(...args) { writes++; return fs.renameSync(...args); } } }, clock);
  settings.writeSettings(dir, { prefs: { theme: 'dark' } });
  writes = 0;
  settings.scheduleSettings(dir, { resViewer: { volume: 10 } });
  settings.scheduleSettings(dir, { resViewer: { volume: 20 } });
  assert.equal(clock.jobs.size, 1);
  assert.equal(settings.readSettings(dir).resViewer.volume, 20);
  clock.run();
  assert.equal(writes, 1);
  settings.scheduleSettings(dir, { resViewer: { volume: 30 } });
  settings.writeSettings(dir, { resWindow: { width: 520 } });
  assert.equal(clock.jobs.size, 0);
  settings.scheduleSettings(dir, { resViewer: { volume: 40 } });
  settings.flushSettings();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'app-settings.json')));
  assert.equal(saved.resViewer.volume, 40);
  assert.equal(saved.resWindow.width, 520);
  assert.equal(saved.prefs.theme, 'dark');
  assert.equal(clock.jobs.size, 0);
});

test('置き換え失敗後も元の設定と保存待ちを残し、再試行で保存する', () => {
  const dir = temp(), target = path.join(dir, 'app-settings.json'), clock = timers();
  fs.writeFileSync(target, '{"port":8123}');
  let fail = true;
  const settings = load('config/app-settings.js', { fs: { ...fs, renameSync(...args) { if (fail) throw Error('rename failed'); return fs.renameSync(...args); } } }, clock);
  let reported;
  settings.scheduleSettings(dir, { prefs: { theme: 'dark' } }, (error) => { reported = error; });
  clock.run();
  assert.match(reported.message, /rename failed/);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"port":8123}');
  assert.deepEqual(fs.readdirSync(dir), ['app-settings.json']);
  fail = false;
  settings.flushSettings();
  const saved = JSON.parse(fs.readFileSync(target));
  assert.equal(saved.port, 8123);
  assert.equal(saved.prefs.theme, 'dark');
});

test('掲示板取得の失敗は呼び出し元に返し、次の取得を妨げない', async () => {
  const handlers = new Map(); let count = 0, running = 0, peak = 0;
  const bbs = load('ipc/bbs-handlers.js', {
    electron: { ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} } },
    '../bbs/feed-session': { FeedSession: class {
      async update() {
        running++; peak = Math.max(peak, running);
        try { await new Promise((r) => setImmediate(r)); if (++count === 1) throw Error('通信失敗'); return count; }
        finally { running--; }
      }
    } }
  });
  bbs.registerBbsHandlers(() => true);
  const event = { sender: {} }, update = () => handlers.get('bbs-update')(event);
  const failed = update(), next = update();
  await assert.rejects(failed, /通信失敗/);
  assert.equal(await next, 2);
  assert.equal(await update(), 3);
  assert.equal(peak, 1);
  await new Promise((r) => setImmediate(r));
});

test('保存結果が逆順で届いても新しい画面設定を巻き戻さない', async () => {
  const { createSettingsController } = await esm('public/js/res-viewer/settings-controller.js');
  const replies = []; let value = { volume: 100, position: 'top' };
  const controller = createSettingsController({ api: { saveSettings: () => new Promise((resolve) => replies.push(resolve)) },
    getSettings: () => value, setSettings: (next) => { value = next; }, apply() {}, onError: assert.fail });
  const first = controller.save({ volume: 10 });
  const second = controller.save({ position: 'bottom' });
  replies[1]({ volume: 10, position: 'bottom' }); await second;
  replies[0]({ volume: 10, position: 'top' }); await first;
  assert.equal(value.position, 'bottom');
  const stale = controller.save({ volume: 20 });
  controller.replace({ volume: 30, position: 'top' });
  replies[2]({ volume: 20, position: 'bottom' }); await stale;
  assert.equal(value.volume, 30);
});

test('FastとHTTPの重複を除き、板全体の未読レスは残す', async () => {
  const { ResponseStore } = await esm('public/js/res-viewer/response-store.js');
  const store = new ResponseStore();
  assert.deepEqual(store.add([{ number: 1 }, { number: 1 }, { number: 2 }]).map((r) => r.number), [1, 2]);
  assert.deepEqual(store.add([{ number: 2 }, { number: 3 }, { number: 4 }, { number: 5 }]).map((r) => r.number), [3, 4, 5]);
  const removable = store.removable(3, 4, 2);
  assert.deepEqual(removable, [1, 2]);
  removable.forEach((n) => store.remove(n));
  assert.deepEqual([...store.byNumber.keys()], [3, 4, 5]);
});

test('読み上げを止めた後に古い音声が完了しても次を読まない', async () => {
  const { createReadingQueue } = await esm('public/js/res-viewer/reading-queue.js');
  const clock = timers(); let finish, current = 0, active = true; const spoken = [];
  const options = { audioMode: 'speech', autoAdvance: true, speakNumber: false, maxChars: 100, aaLength: 200, voice: '', volume: 100, rate: 0 };
  const stream = { showTelop() {}, endTelop() {}, telopProgress() {} };
  const queue = createReadingQueue({ getSettings: () => options, getThread: () => ({ title: 'test', count: 2 }), getMode: () => 'thread',
    getCurrentNumber: () => current, setCurrent: (n) => { current = n; }, getRules: () => [], getNgWords: () => [],
    responsesByNumber: new Map([[1, { number: 1, body: 'one' }], [2, { number: 2, body: 'two' }]]),
    getSpeaker: () => ({ cancel() {}, speak: (text) => { spoken.push(text); return new Promise((resolve) => { finish = resolve; }); } }),
    getStreamControl: () => stream, save() {}, onFinished() {}, isActive: () => active,
    setTimer: clock.setTimeout, clearTimer: clock.clearTimeout });
  const first = queue.readResponse(1);
  queue.stopReading(false);
  finish(); await first;
  clock.run();
  assert.deepEqual(spoken, ['one']);
  active = false;
  await queue.readResponse(2);
  queue.schedulePump(); clock.run();
  assert.deepEqual(spoken, ['one']);
});

test('着信音の後にレスを順番に読み、音声の途中に新着が来ても二重に読まない', async () => {
  const { createReadingQueue } = await esm('public/js/res-viewer/reading-queue.js');
  const clock = timers(); let current = 0, finish, finishSound; const events = [];
  const options = { audioMode: 'speechSound', sound: 'sound1', soundVolume: 50, autoAdvance: true,
    speakNumber: false, maxChars: 100, aaLength: 200, voice: '', volume: 100, rate: 0 };
  const queue = createReadingQueue({ getSettings: () => options, getThread: () => ({ title: 'test', count: 2 }), getMode: () => 'thread',
    getCurrentNumber: () => current, setCurrent: (n) => { current = n; }, getRules: () => [], getNgWords: () => [],
    responsesByNumber: new Map([[1, { number: 1, body: 'one' }], [2, { number: 2, body: 'two' }]]),
    getSpeaker: () => ({ cancel() {}, speak: (text) => { events.push(text); return new Promise((resolve) => { finish = resolve; }); } }),
    getStreamControl: () => ({ showTelop() {}, endTelop() {}, telopProgress() {} }),
    save() {}, onFinished() {}, isActive: () => true,
    sound: () => { events.push('sound'); return new Promise((resolve) => { finishSound = resolve; }); },
    setTimer: clock.setTimeout, clearTimer: clock.clearTimeout });
  const notified = queue.notifyNewResponses();
  clock.run(); assert.deepEqual(events, ['sound']);
  finishSound(); await notified; clock.run();
  assert.deepEqual(events, ['sound', 'one']);
  queue.schedulePump(); clock.run();
  assert.deepEqual(events, ['sound', 'one']);
  finish(); await new Promise((resolve) => setImmediate(resolve)); clock.run();
  assert.deepEqual(events, ['sound', 'one', 'two']);
  finish(); await new Promise((resolve) => setImmediate(resolve)); clock.run();
  assert.equal(current, 2);
  assert.equal(clock.jobs.size, 0);
});

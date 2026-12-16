// 動画リクエスト：受け付けの決まり・流す番の確かめ・掲示板・見せる中身・権限
const test = require('node:test');
const assert = require('node:assert/strict');
const { VideoRequest, parseVideoId, firstVideoId, fetchVideoInfo, LIMITS } = require('../server/video-request');
const { registerVideoRequest } = require('../ipc/video-request-handlers');

const id = n => `vid${String(n).padStart(8, '0')}`;   // 11文字の動画番号
const url = n => `https://www.youtube.com/watch?v=${id(n)}`;

function setup({ fetchInfo = async videoId => ({ title: `題名 ${videoId}` }), hosting = true } = {}) {
  const timers = [];
  const saved = [];
  const v = new VideoRequest({ clients: new Map(), hasHost: () => hosting, sendTo() {} }, {
    fetchInfo, read: async () => ({ found: false }), write: async (_file, data) => { saved.push(data); },
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: t => { t.cleared = true; }
  });
  v.file = 'test';
  return { v, timers, saved, setHost: value => { hosting = value; v.refreshHosting(); } };
}

test('URL は YouTube の動画だけを厳しく読む。掲示板のレスは先頭の1件だけ', () => {
  assert.equal(parseVideoId('https://youtu.be/abcdefghijk'), 'abcdefghijk');
  assert.equal(parseVideoId('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
  assert.equal(parseVideoId('https://m.youtube.com/watch?v=abcdefghijk&t=3'), 'abcdefghijk');
  for (const bad of ['', 'abcdefghijk', 'https://example.com/watch?v=abcdefghijk', 'ftp://youtu.be/abcdefghijk', 'https://youtu.be/short', null, 1])
    assert.equal(parseVideoId(bad), null, String(bad));
  assert.equal(firstVideoId('これ見て ttps://youtu.be/aaaaaaaaaaa と https://youtu.be/bbbbbbbbbbb'), 'aaaaaaaaaaa');
  assert.equal(firstVideoId('www.youtube.com/watch?v=ccccccccccc'), 'ccccccccccc');
  assert.equal(firstVideoId('動画なし'), null);
});

test('受け付けの決まり：受付中だけ・1回線1件・10件まで・同じ動画は1つ', async () => {
  const { v } = setup();
  await assert.rejects(v.add({ url: url(1), owner: 'ip:a', from: 'listener' }), /受け付けていません/);
  await v.action('accepting', true);
  await assert.rejects(v.add({ url: 'https://example.com', owner: 'ip:a', from: 'listener' }), /YouTube の動画/);
  await v.add({ url: url(1), owner: 'ip:a', from: 'listener' });
  assert.equal(v.current.videoId, id(1));             // 何も流れていなければすぐ流す
  await assert.rejects(v.add({ url: url(2), owner: 'ip:a', from: 'listener' }), /1回線につき1件/);   // 流れている間も1件
  await assert.rejects(v.add({ url: url(1), owner: 'ip:b', from: 'listener' }), /もう順番待ち/);
  for (let n = 0; n < LIMITS.queue; n++) await v.add({ url: url(10 + n), owner: `ip:q${n}`, from: 'listener' });
  await assert.rejects(v.add({ url: url(99), owner: 'ip:z', from: 'listener' }), /いっぱい/);
  assert.equal(v.queue.length, LIMITS.queue);
});

test('確かめている間の二重送りを断り、YouTube の答えがだめなら入れない', async () => {
  let release;
  const { v } = setup({ fetchInfo: () => new Promise(resolve => { release = resolve; }) });
  await v.action('accepting', true);
  const first = v.add({ url: url(1), owner: 'ip:a', from: 'listener' });
  await assert.rejects(v.add({ url: url(2), owner: 'ip:a', from: 'listener' }), /1回線につき1件/);
  release({ title: 'ok' });
  await first;
  const bad = setup({ fetchInfo: async () => { throw Error('埋め込みが許可されていない動画です'); } }).v;
  await bad.action('accepting', true);
  await assert.rejects(bad.add({ url: url(3), owner: 'ip:a', from: 'listener' }), /埋め込み/);
  assert.equal(bad.queue.length + (bad.current ? 1 : 0), 0);
});

test('流す番：長すぎる・ライブ・始まらない・再生器のエラーは飛ばして理由を残す', async () => {
  const { v, timers } = setup();
  await v.action('accepting', true);
  await v.action('maxMinutes', 10);
  for (let n = 1; n <= 5; n++) await v.add({ url: url(n), owner: `ip:${n}`, from: 'listener' });
  const ids = () => v.current?.videoId;
  assert.equal(ids(), id(1));
  v.report({ kind: 'playing', id: v.current.id, duration: 601 });            // 10分を超える
  assert.equal(ids(), id(2));
  v.report({ kind: 'playing', id: v.current.id, duration: 0, live: true }); // ライブ
  assert.equal(ids(), id(3));
  timers.at(-1).fn();                                                        // 15秒たっても始まらない
  assert.equal(timers.at(-1).ms, 15000);
  assert.equal(ids(), id(4));
  v.report({ kind: 'error', id: v.current.id, code: 150 });
  assert.equal(ids(), id(5));
  assert.deepEqual(v.rejected.map(r => r.reason), ['埋め込みが許可されていない動画です', '読み込めませんでした（15秒たっても始まりません）', 'ライブ配信は流せません', '長さが上限（10分）を超えています']);
  v.report({ kind: 'playing', id: 'old', duration: 30 });                   // 前の動画の知らせは無視
  assert.equal(v.current.state, 'loading');
  v.report({ kind: 'playing', id: v.current.id, duration: 30 });
  assert.equal(v.current.state, 'playing');
  assert.ok(timers.at(-1).cleared);
  v.report({ kind: 'ended', id: v.current.id });
  assert.equal(v.current, null);
});

test('動画の長さは120分まで指定でき、無制限でもライブ配信は断る', async () => {
  const { v, saved } = setup();
  await v.action('accepting', true);
  await v.action('maxMinutes', 120);
  await v.add({ url: url(1), owner: 'ip:a', from: 'listener' });
  v.report({ kind:'playing', id:v.current.id, duration:7201 });
  assert.equal(v.current, null);
  assert.match(v.rejected[0].reason, /120分/);
  await v.action('maxMinutes', 0);
  assert.equal(saved.at(-1).maxMinutes, 0);
  assert.equal(v.listenerSnapshot().maxMinutes, 0);
  await v.add({ url: url(2), owner: 'ip:a', from: 'listener' });
  v.report({ kind:'playing', id:v.current.id, duration:10800 });
  assert.equal(v.current.state, 'playing');
  await v.action('skip');
  await v.add({ url: url(3), owner: 'ip:a', from: 'listener' });
  v.report({ kind:'playing', id:v.current.id, duration:10800, live:true });
  assert.equal(v.current, null);
  assert.match(v.rejected[0].reason, /ライブ配信/);
});

test('配信者の操作：止める・飛ばす・シーク・音量・位置と大きさは決まった値だけ。設定は保存する', async () => {
  const { v, saved } = setup();
  await v.action('accepting', true);
  await v.add({ url: url(1), owner: 'ip:a', from: 'listener' });
  await assert.rejects(v.action('seek', 10), /今は動かせません/);           // 始まる前は動かさない
  v.report({ kind: 'playing', id: v.current.id, duration: 120 });
  await v.action('seek', 500);
  assert.equal(v.displaySnapshot().seek.to, 120);                            // 長さを超えない
  await v.action('pause', true);
  assert.equal(v.displaySnapshot().paused, true);
  for (const [action, value] of [['volume', 101], ['volume', 1.5], ['corner', 'middle'], ['size', 40], ['maxMinutes', 45], ['fromBbs', 'yes'], ['nope', 1]])
    await assert.rejects(v.action(action, value));
  await v.action('volume', 20); await v.action('corner', 'center'); await v.action('size', 100); await v.action('muted', true);
  assert.deepEqual(saved.at(-1), { version: 1, accepting: true, maxMinutes: 30, fromBbs: false, corner: 'center', size: 100, volume: 20, muted: true });
  await v.action('skip');
  assert.equal(v.current, null);
});

test('リスナーに見せる中身：題名と自分の印だけ。動画番号や送り主は出さない。取り消しは自分の分だけ', async () => {
  const { v } = setup();
  const sent = [];
  const a = { readyState: 1, bufferedAmount: 0 }, b = { readyState: 1, bufferedAmount: 0 };
  v.manager = { clients: new Map([[a, { role: 'viewer' }], [b, { role: 'viewer' }]]), getClientIp: ws => (ws === a ? '1.1.1.1' : '2.2.2.2'), sendTo: (ws, m) => sent.push([ws, m]) };
  let clock = 0;
  v.now = () => (clock += 2000);
  await v.action('accepting', true);
  await v.handle(a, { action: 'add', url: url(1) });
  await v.handle(b, { action: 'add', url: url(2) });
  const mine = v.listenerSnapshot('ip:2.2.2.2');
  assert.deepEqual(mine.queue.map(item => item.mine), [true]);
  assert.equal(mine.current.mine, false);
  // 題名は「題名 <動画番号>」で作っているので、番号そのものではなく項目名で確かめる
  assert.doesNotMatch(JSON.stringify(mine), /1\.1\.1\.1|2\.2\.2\.2|"owner"|"videoId"|"from"/);
  await v.handle(a, { action: 'cancel', id: v.queue[0].id });               // 他人の分は消せない
  assert.equal(v.queue.length, 1);
  await v.handle(b, { action: 'cancel', id: v.queue[0].id });
  assert.equal(v.queue.length, 0);
  assert.ok(sent.some(([ws, m]) => ws === a && m.type === 'video-request-result' && m.ok));
  // 配信者を名乗る接続や、1秒以内の連続送りは受け付けない
  v.manager.clients.set(a, { role: 'host' });
  await v.handle(a, { action: 'add', url: url(3) });
  v.now = () => 5;
  v.requests = new WeakMap([[b, 4]]);
  await v.handle(b, { action: 'add', url: url(4) });
  assert.match(sent.at(-1)[1].message, /少し待って/);
  assert.equal(v.queue.length, 0);
});

test('掲示板：選んだ時だけ、新着レスの先頭の YouTube を1件。最初の読み込みと同じレスは拾わない', async () => {
  const { v } = setup();
  await v.action('accepting', true);
  const info = { url: 'https://jbbs.shitaraba.net/bbs/read.cgi/game/1/1700000000/' };
  const res = (number, body) => ({ number, body });
  v.observe({ info, baseline: true, responses: [res(1, 'https://youtu.be/aaaaaaaaaaa')] });
  v.observe({ info, responses: [res(2, 'https://youtu.be/bbbbbbbbbbb')] });          // 選ぶ前（既読にだけする）
  await v.action('fromBbs', true);
  v.observe({ info, responses: [res(2, 'https://youtu.be/bbbbbbbbbbb'), res(3, '1つ目 https://youtu.be/ccccccccccc 2つ目 https://youtu.be/ddddddddddd')] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(v.current.videoId, 'ccccccccccc');
  assert.equal(v.current.from, 'bbs:3');
  assert.equal(v.queue.length, 0);
});

test('YouTube の公開情報：埋め込み禁止・無い・つながらないを見分ける', async () => {
  const reply = (status, body = '{}') => async () => ({ status, ok: status === 200, text: async () => body });
  assert.deepEqual(await fetchVideoInfo('abcdefghijk', { fetch: reply(200, '{"title":"ねこ\\n動画"}') }), { title: 'ねこ 動画' });
  await assert.rejects(fetchVideoInfo('abcdefghijk', { fetch: reply(401) }), /埋め込み/);
  await assert.rejects(fetchVideoInfo('abcdefghijk', { fetch: reply(404) }), /見つからない/);
  await assert.rejects(fetchVideoInfo('abcdefghijk', { fetch: async () => { throw Error('offline'); } }), /確かめられませんでした/);
});

test('IPC：操作は本体とインジケーター、結果の知らせは表示部だけ', async () => {
  const handlers = {}, calls = [];
  const server = { ready: Promise.resolve(), onVideoRequest() {}, onVideoRequestProgress() {},
    getVideoRequest: () => 'host', getVideoRequestIndicator: () => 'ind', getVideoRequestDisplay: () => 'disp',
    videoRequestAction: (...a) => { calls.push(a); return 'ok'; }, reportVideoRequest: e => calls.push(['report', e]) };
  registerVideoRequest({ ipcMain: { handle: (k, f) => { handlers[k] = f; } }, isMain: e => e.main, isIndicator: e => e.ind, isDisplay: e => e.disp,
    mainWindow: { getMainWindow: () => null }, overlayManager: { sendToOverlay() {}, sendToIndicator() {} }, getServer: () => server });
  await assert.rejects(handlers['video-request-action']({ disp: true }, 'skip'));
  await assert.rejects(handlers['video-request-report']({ main: true }, { kind: 'ended' }));
  await assert.rejects(handlers['video-request-display']({ ind: true }));
  assert.equal(await handlers['video-request-action']({ ind: true }, 'skip'), 'ok');
  assert.equal(await handlers['video-request-action']({ main: true }, 'pause', true), 'ok');
  await handlers['video-request-report']({ disp: true }, { kind: 'ended' });
  assert.deepEqual(calls, [['skip', undefined], ['pause', true], ['report', { kind: 'ended' }]]);
});


test('ホスト解除で受付・再生・順番待ちを止め、前の確認結果を次の配信へ持ち越さない', async () => {
  let resolveOld, resolveNew;
  const { v, timers, setHost } = setup({ hosting: false, fetchInfo: videoId => {
    if (videoId === id(3)) return new Promise(resolve => { resolveOld = resolve; });
    if (videoId === id(4)) return new Promise(resolve => { resolveNew = resolve; });
    return Promise.resolve({ title: videoId });
  } });
  await v.action('accepting', true);
  assert.equal(v.listenerSnapshot().accepting, false);
  setHost(true);
  assert.equal(v.listenerSnapshot().accepting, true);
  await v.add({ videoId: id(1), owner: 'ip:a' });
  await v.add({ videoId: id(2), owner: 'ip:b' });
  const old = v.add({ videoId: id(3), owner: 'ip:c' });
  const oldRejected = assert.rejects(old, /受付が終了/);
  setHost(false);
  assert.equal(v.listenerSnapshot().accepting, false);
  assert.equal(v.displaySnapshot().current, null);
  assert.deepEqual(v.queue, []);
  assert.ok(timers[0].cleared);
  await assert.rejects(v.add({ videoId: id(5), owner: 'ip:d' }), /受け付けていません/);

  setHost(true);
  assert.equal(v.listenerSnapshot().accepting, true);
  const next = v.add({ videoId: id(4), owner: 'ip:c' });
  resolveOld({ title: '前の配信の動画' });
  await oldRejected;
  await assert.rejects(v.add({ videoId: id(6), owner: 'ip:c' }), /1回線につき1件/);
  resolveNew({ title: '新しい配信の動画' });
  await next;
  assert.equal(v.displaySnapshot().current.id, v.current.id);
  assert.equal(v.current.videoId, id(4));
  v.report({ kind: 'playing', id: v.current.id, duration: 0 });
  assert.equal(v.displaySnapshot().current.state, 'loading');
  v.report({ kind: 'playing', id: v.current.id, duration: 60 });
  assert.equal(v.displaySnapshot().current.state, 'playing');
});

test('表示部は判定が通るまで消音・非表示。スキップしたプレイヤーの通知は無視する', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/video-request-overlay.js'), 'utf8');
  const players = [], reports = [], classes = new Set();
  let apply, tick;
  const layer = {
    hidden: true,
    classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } }
  };
  const frame = { style: {}, replaceChildren() {} };
  function Player(_target, { videoId, events, playerVars }) {
    const calls = [];
    Object.assign(this, {
      videoId, calls, events, duration: 0,
      mute: () => calls.push('mute'),
      unMute: () => calls.push('unmute'),
      setVolume() {},
      playVideo: () => calls.push('play'),
      getDuration: () => this.duration,
      getCurrentTime: () => 0,
      destroy: () => calls.push('destroy')
    });
    assert.equal(playerVars.autoplay, 0);
    players.push(this);
  }
  const api = {
    onDisplay: callback => { apply = callback; return () => {}; },
    getDisplay: async () => null,
    report: async event => { reports.push(event); }
  };
  vm.runInNewContext(source, {
    window: { YT: { Player, PlayerState: { PLAYING: 1, ENDED: 0 } }, electronAPI: { videoRequest: api }, addEventListener() {} },
    document: { getElementById: name => name === 'videoRequestLayer' ? layer : frame, createElement: () => ({}) },
    innerWidth: 800, innerHeight: 450, location: { origin: 'http://127.0.0.1' },
    setInterval: callback => { tick = callback; }
  });

  const state = (revision, current) => ({ revision, current, seek: { seq: 0 }, size: 50, volume: 60, paused: false });
  const id1 = { id: 'a', videoId: id(1), state: 'loading' };
  const id2 = { id: 'b', videoId: id(2), state: 'loading' };
  apply(state(1, id1));
  await Promise.resolve();
  const first = players[0];
  assert.ok(classes.has('is-validating'));
  assert.equal(layer.hidden, false); // プレイヤーは表示部の幅を使って読み込める。
  apply(state(2, id2));
  await Promise.resolve();
  const next = players[1];
  first.events.onReady({ target: first });
  first.events.onStateChange({ data: 0 });
  first.events.onError({ data: 100 });
  assert.deepEqual(first.calls, ['destroy']);
  assert.equal(reports.length, 0);

  next.events.onReady({ target: next });
  next.events.onStateChange({ data: 1 });
  assert.deepEqual(next.calls, ['mute', 'play']);
  assert.equal(reports.length, 0);
  next.duration = 30;
  tick();
  assert.ok(classes.has('is-validating'));
  assert.deepEqual(reports.map(event => [event.id, event.kind]), [['b', 'playing']]);
  assert.ok(!next.calls.includes('unmute'));

  apply(state(3, { ...id2, state: 'playing' }));
  assert.ok(!classes.has('is-validating'));
  assert.ok(next.calls.includes('unmute'));
  apply(state(4, null));
  assert.ok(layer.hidden);
  assert.equal(next.calls.at(-1), 'destroy');
});

test('受付設定を復元し、ホスト待機中と動画機能OFFの間は受付を止める', async () => {
  const {v, saved} = setup();
  await v.action('accepting', true);
  const restarted = setup({hosting:false});
  restarted.v.read = async (_file, valid) => {
    const data = saved.at(-1);
    assert.equal(valid(data), true);
    return { found:true, data };
  };
  await restarted.v.initialize('test');
  assert.equal(restarted.v.hostSnapshot().accepting,true);
  assert.equal(restarted.v.listenerSnapshot().accepting,false);
  restarted.setHost(true);
  assert.equal(restarted.v.listenerSnapshot().accepting,true);
  restarted.v.setEnabled(false);
  assert.equal(restarted.v.listenerSnapshot().accepting,false);
  restarted.v.setEnabled(true);
  assert.equal(restarted.v.listenerSnapshot().accepting,true);
  restarted.v.write = async () => { throw Error('保存失敗'); };
  await assert.rejects(restarted.v.action('accepting',false), /保存失敗/);
  assert.equal(restarted.v.hostSnapshot().accepting,true);
});

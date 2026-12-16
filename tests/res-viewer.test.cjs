const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const root = path.resolve(__dirname, '..');
const bbs = require('../bbs/thread-reader');

const sjis = (text) => Buffer.from(new TextEncoder().encode(text)); // ASCII のみのテスト文字列
function datLine(name, mail, date, body, title = '') { return `${name}<>${mail}<>${date}<>${body}<>${title}\n`; }

/** dat を配信する偽サーバー。Range と If-Modified-Since を本物と同じように扱う */
function fakeDatServer(initial) {
  const server = { content: Buffer.from(initial), requests: [] };
  server.fetch = async (url, { headers = {} } = {}) => {
    server.requests.push({ url, headers });
    const respond = (status, body = Buffer.alloc(0), extra = {}) => ({
      status, ok: status >= 200 && status < 300,
      headers: new Map(Object.entries({ 'content-type': 'text/plain; charset=Shift_JIS', 'last-modified': 'Sun, 25 Oct 2026 00:00:00 GMT', ...extra })),
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length)
    });
    if (headers.Range) {
      const start = Number(/bytes=(\d+)-/.exec(headers.Range)[1]);
      if (start >= server.content.length) return respond(416);
      if (start === server.content.length - 1 && server.notModified) return respond(304);
      return respond(206, server.content.subarray(start));
    }
    return respond(200, server.content);
  };
  return server;
}

test('thread URLs of shitaraba and 2ch-style boards are recognised', () => {
  const s = bbs.parseThreadUrl('http://jbbs.livedoor.jp/bbs/read.cgi/game/42885/1394127385/l50');
  assert.equal(s.style, 'shitaraba');
  assert.equal(s.rawUrl, 'https://jbbs.shitaraba.net/bbs/rawmode.cgi/game/42885/1394127385/');
  assert.equal(s.boardUrl, 'https://jbbs.shitaraba.net/game/42885/');
  const j = bbs.parseThreadUrl('https://bbs.jpnkn.com/test/read.cgi/sapio/1792300189/');
  assert.equal(j.style, 'nichan');
  assert.equal(j.rawUrl, 'https://bbs.jpnkn.com/sapio/dat/1792300189.dat');
  assert.equal(bbs.parseThreadUrl('https://example.com/'), null);
  assert.equal(bbs.parseThreadUrl('javascript:alert(1)'), null);
  assert.equal(bbs.parseBoardUrl('https://jbbs.shitaraba.net/game/42885/').subjectUrl, 'https://jbbs.shitaraba.net/game/42885/subject.txt');
  assert.equal(bbs.parseBoardUrl('https://bbs.jpnkn.com/sapio').subjectUrl, 'https://bbs.jpnkn.com/sapio/subject.txt');
});

test('board markup becomes plain text without tags', () => {
  assert.equal(bbs.toPlainText(' <a href="../test/read.cgi/x/1/5">&gt;&gt;5</a> ok<br> next &amp; <b>b</b> &#x3042;<script>x</script> '), '>>5 ok\nnext & b あ');
  const res = bbs.parseLine('nichan', 'name </b>◆trip<b><>sage<>2026/10/18(日) 14:09:49.27 ID:abc<> hi <>title', 1);
  assert.deepEqual([res.name, res.mail, res.date, res.id, res.body, res.title], ['name ◆trip', 'sage', '2026/10/18(日) 14:09:49.27', 'abc', 'hi', 'title']);
});

test('dat threads load once, then fetch only the new part', async () => {
  const server = fakeDatServer(datLine('a', '', 'd ID:x', 'one', 'T') + datLine('b', 'sage', 'd ID:y', 'two'));
  const reader = new bbs.ThreadReader('https://bbs.jpnkn.com/test/read.cgi/sapio/1/', { fetch: server.fetch });
  let result = await reader.update();
  assert.equal(result.reset, true);
  assert.deepEqual(result.responses.map((r) => r.number), [1, 2]);
  assert.equal(reader.title, 'T');

  server.content = Buffer.concat([server.content, sjis(datLine('c', '', 'd', 'three'))]);
  result = await reader.update();
  assert.equal(result.reset, false);
  assert.deepEqual(result.responses.map((r) => [r.number, r.body]), [[3, 'three']]);
  assert.match(server.requests.at(-1).headers.Range, /^bytes=\d+-$/);

  server.notModified = true;
  result = await reader.update();
  assert.deepEqual(result.responses, []);
  server.notModified = false;

  // 途中のレスが消される（あぼーん）と全体を取り直す
  server.content = sjis(datLine('a', '', 'd', 'one', 'T') + datLine('c', '', 'd', 'three') + datLine('d', '', 'd', 'four') + datLine('e', '', 'd', 'five'));
  result = await reader.update();
  assert.equal(result.reset, true);
  assert.deepEqual(result.responses.map((r) => r.body), ['one', 'three', 'four', 'five']);

  // 短くなって範囲外（416）でも取り直す
  server.content = sjis(datLine('a', '', 'd', 'one', 'T'));
  result = await reader.update();
  assert.equal(result.reset, true);
  assert.equal(result.responses.length, 1);
});

test('shitaraba fills deleted numbers and asks only for new numbers', async () => {
  const requests = [];
  const pages = {
    'https://jbbs.shitaraba.net/bbs/api/setting.cgi/game/1/': 'BBS_THREAD_STOP=5000\n',
    'https://jbbs.shitaraba.net/bbs/rawmode.cgi/game/1/2/': '1<>n<><>d<>one<>T<>id1\n3<>n<><>d<>three<><>id1\n',
    'https://jbbs.shitaraba.net/bbs/rawmode.cgi/game/1/2/4-': '4<>n<>sage<>d<>four<><>id2\n'
  };
  const fetch = async (url) => {
    requests.push(url);
    const body = Buffer.from(pages[url] || '');
    return { status: 200, ok: true, headers: new Map([['content-type', 'text/plain; charset=EUC-JP']]), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  const reader = new bbs.ThreadReader('https://jbbs.shitaraba.net/bbs/read.cgi/game/1/2/', { fetch });
  let result = await reader.update();
  assert.deepEqual(result.responses.map((r) => [r.number, r.body, !!r.deleted]), [[1, 'one', false], [2, '＜削除＞', true], [3, 'three', false]]);
  assert.equal(reader.info.threadStop, 5000);
  result = await reader.update();
  assert.deepEqual(result.responses.map((r) => r.number), [4]);
  assert.equal(requests.filter((url) => url.includes('setting.cgi')).length, 1);
});

test('thread lists come from subject.txt without duplicates', async () => {
  const body = Buffer.from('1398823124.cgi,Contact(8)\n1394127385.cgi,Test &amp; more(17)\n1398823124.cgi,Contact(8)\n');
  const fetch = async () => ({ status: 200, ok: true, headers: new Map(), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) });
  const list = await bbs.fetchThreadList('https://jbbs.shitaraba.net/game/42885/', { fetch });
  assert.deepEqual(list.threads.map((t) => [t.title, t.count]), [['Contact', 8], ['Test & more', 17]]);
  assert.equal(list.threads[1].url, 'https://jbbs.shitaraba.net/bbs/read.cgi/game/42885/1394127385/');
});

test('res body tokens split URLs and anchors; colour levels follow the classic viewer', async () => {
  const format = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(root, 'public/js/res-viewer/res-format.js'))).toString('base64'));
  const tokens = format.tokenizeBody('see >>12 and ＞＞３-５ at ttp://a.example/x?y=1 end');
  assert.deepEqual(tokens.map((t) => t.type), ['text', 'anchor', 'text', 'anchor', 'text', 'url', 'text']);
  assert.deepEqual([tokens[1].from, tokens[3].from, tokens[3].to, tokens[5].href], [12, 3, 5, 'http://a.example/x?y=1']);
  assert.deepEqual(format.splitDateTime('2026/10/18(日) 14:09:49.27'), { date: '2026/10/18(日)', time: '14:09' });
  assert.deepEqual([format.authorClass(''), format.authorClass('sage'), format.authorClass('a@b')], ['', 'sage', 'mail']);
  assert.deepEqual([format.countableId('???'), format.countableId(''), format.countableId('abc')], [false, false, true]);
  assert.deepEqual([0, 1, 3].map(format.refLevel), ['', 'ref1', 'ref3']);
  assert.deepEqual([1, 2, 5].map(format.idLevel), ['', 'id2', 'id5']);
});

test('res viewer settings are clamped and unknown values fall back', () => {
  const filename = path.join(root, 'ipc/bbs-handlers.js');
  const localRequire = createRequire(filename);
  const context = { module: { exports: {} }, require: (name) => name === 'electron' ? { ipcMain: {}, app: {} } : localRequire(name), console, Buffer, TextDecoder, AbortSignal };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  const { normalizeSettings } = context.module.exports;
  const value = normalizeSettings({ ratio: 5, position: 'left', fontSize: 2, collapsed: 'x', fields: { name: true, bogus: true }, lastUrl: 42 });
  assert.equal(value.ratio, 0.9);
  assert.equal(value.position, 'top');
  assert.equal(value.fontSize, 9);
  assert.equal(value.collapsed, '');
  assert.equal(value.lastUrl, '');
  assert.equal(JSON.stringify(value.fields), JSON.stringify({ number: true, name: true, date: false, time: true, id: false }));
  assert.equal(normalizeSettings(null).autoUpdate, true);
});

test('speech text follows pronunciation rules, cuts long replies, and handles AA and NG words', async () => {
  const speech = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(root, 'public/js/res-viewer/speech-text.js'))).toString('base64'));
  const rules = speech.parseRules(speech.DEFAULT_PRONUNCIATIONS + '\n(broken/x\nfoo/バー/i');
  assert.ok(rules.length >= 28);
  const options = { speakNumber: true, maxChars: 20, aaLength: 200, aaText: 'アスキーアート' };
  const res = (body, extra = {}) => ({ number: 7, name: 'n', mail: '', body, ...extra });
  assert.equal(speech.speechFor(res('今日 FOO www'), options, { rules }).text, 'レス7\nキョウ バー ワラワラ');
  assert.equal(speech.speechFor(res('見て http://example.com/a?b=1 だ'), { ...options, speakNumber: false }, { rules }).text, '見て リンク だ');
  assert.equal(speech.speechFor(res('あ'.repeat(30)), { ...options, speakNumber: false }, { rules: [] }).text, 'あ'.repeat(20) + '\n(長文のため以下省略)');
  const aa = speech.speechFor(res('（´・ω・｀）∀「こんにちは」'), options, { rules });
  assert.deepEqual([aa.aa, aa.text], [true, 'レス7\nこんにちは\nアスキーアート']);
  assert.equal(speech.speechFor(res('ok', { name: 'spammer' }), options, { rules, ngWords: speech.parseWords('spam\n\n') }).text, 'レス7\n(NG Word)');
  assert.equal(speech.speedScale(0), 1);
  assert.equal(speech.speedScale(10), 2);
  assert.equal(speech.speedScale(-10), 0.5);
});

test('engine voices are listed from running engines only and synthesis goes to fixed local URLs', async () => {
  const engine = require('../tts/engine-client');
  const calls = [];
  const json = (value) => ({ ok: true, status: 200, json: async () => value });
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === 'http://127.0.0.1:50021/speakers') return json([{ name: 'ずんだもん', styles: [{ name: 'ノーマル', id: 3 }, { name: '歌', id: 9, type: 'sing' }] }]);
    if (url.endsWith('/speakers')) throw new Error('ECONNREFUSED');
    if (url.includes('/audio_query')) return json({ speedScale: 1, accent_phrases: [] });
    if (url.includes('/synthesis')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([82, 73, 70, 70]).buffer };
    throw new Error('unexpected ' + url);
  };
  const voices = await engine.listEngineVoices({ fetch });
  assert.deepEqual(voices.map((v) => [v.id, v.label]), [['VOICEVOX:3', 'VOICEVOX:ずんだもん（ノーマル）']]);
  const wav = await engine.synthesize({ engine: 'VOICEVOX', style: 3, text: 'こんにちは', speed: 9 }, { fetch });
  assert.equal(wav.toString('ascii'), 'RIFF');
  const query = calls.find((c) => c.url.includes('/audio_query'));
  assert.equal(query.url, 'http://127.0.0.1:50021/audio_query?speaker=3&text=' + encodeURIComponent('こんにちは'));
  assert.equal(JSON.parse(calls.find((c) => c.url.includes('/synthesis')).options.body).speedScale, 2);
  await assert.rejects(engine.synthesize({ engine: 'http://evil.example', style: 1, text: 'x' }, { fetch }), /声の指定/);
});

test('board redirects are followed only to public http(s) servers, at most three times', async () => {
  const body = Buffer.from('a<><>d<>one<>T\n');
  const ok = { status: 200, ok: true, headers: new Map(), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  const redirect = (location) => ({ status: 302, ok: false, headers: new Map([['location', location]]) });
  const run = async (locations) => {
    const seen = [];
    const fetch = async (url, options) => {
      seen.push(url);
      assert.equal(options.redirect, 'manual');
      const next = locations.shift();
      return next ? redirect(next) : ok;
    };
    const reader = new bbs.ThreadReader('https://bbs.jpnkn.com/test/read.cgi/sapio/1/', { fetch });
    return { result: await reader.update(), seen };
  };
  const followed = await run(['https://mirror.example/sapio/dat/1.dat']);
  assert.equal(followed.result.responses.length, 1);
  assert.deepEqual(followed.seen.slice(-1), ['https://mirror.example/sapio/dat/1.dat']);
  for (const target of ['http://localhost:7244/api/stamp-config', 'http://127.0.0.1:7244/', 'http://192.168.1.1/', 'http://[::1]/', 'file:///C:/x', 'http://169.254.169.254/']) {
    await assert.rejects(run([target]), /許可されていない場所/, target);
  }
  await assert.rejects(run(['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://d.example/']), /転送が多すぎます/);
});

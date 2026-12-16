const test = require('node:test');
const assert = require('node:assert/strict');
const { postNewThread, encodeText, readResult } = require('../bbs/poster');

/** 送られたフォームを、その掲示板の文字コードで読み戻す */
function decodeForm(body, encoding) {
  const out = {};
  for (const pair of String(body).split('&')) {
    const [key, value] = pair.split('=');
    const bytes = [];
    for (let i = 0; i < value.length; i++) {
      if (value[i] === '%') { bytes.push(parseInt(value.slice(i + 1, i + 3), 16)); i += 2; } else if (value[i] === '+') bytes.push(0x20);
      else bytes.push(value.charCodeAt(i));
    }
    out[key] = new TextDecoder(encoding).decode(Uint8Array.from(bytes));
  }
  return out;
}

function fakeBoard(pages, encoding) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    const page = pages.shift();
    const body = Buffer.from(encodeText(page.html, encoding));
    return {
      status: page.status || 200,
      headers: { get: () => null, getSetCookie: () => page.cookies || [] },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length)
    };
  };
  return { fetch, calls };
}

test('jpnkn: posts a new thread to bbs.cgi in Shift_JIS', async () => {
  const board = fakeBoard([{ html: '<html><head><title>書きこみました。</title></head><body>書きこみが終わりました。</body></html>' }], 'shift_jis');
  const result = await postNewThread({ boardUrl: 'https://bbs.jpnkn.com/sapio/', title: '配信スレ①', name: 'さぴお', mail: 'sage', body: '本文です\nよろしく😀' },
    { fetch: board.fetch, now: () => 1_800_000_000_000 });
  assert.deepEqual(result, { ok: true });
  const call = board.calls[0];
  assert.equal(call.url, 'https://bbs.jpnkn.com/test/bbs.cgi');
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Referer, 'https://bbs.jpnkn.com/sapio/');
  const form = decodeForm(call.body, 'shift_jis');
  assert.deepEqual([form.bbs, form.subject, form.FROM, form.mail, form.MESSAGE, form.submit],
    ['sapio', '配信スレ①', 'さぴお', 'sage', '本文です\nよろしく&#128512;', '新規スレッド作成']);
  assert.equal(form.time, String(1_800_000_000 - 60));
});

test('shitaraba: posts a new thread to write.cgi in EUC-JP', async () => {
  const board = fakeBoard([{ html: '<html><head><title>書きこみました</title></head><body>ok</body></html>' }], 'euc-jp');
  const result = await postNewThread({ boardUrl: 'https://jbbs.shitaraba.net/game/42885/', title: 'テスト', body: 'こんにちは' }, { fetch: board.fetch });
  assert.equal(result.ok, true);
  assert.equal(board.calls[0].url, 'https://jbbs.shitaraba.net/bbs/write.cgi/game/42885/');
  const form = decodeForm(board.calls[0].body, 'euc-jp');
  assert.deepEqual([form.DIR, form.BBS, form.SUBJECT, form.MESSAGE], ['game', '42885', 'テスト', 'こんにちは']);
});

test('a confirmation page is answered once with the received cookie', async () => {
  const board = fakeBoard([
    { html: '<html><head><title>■ 書き込み確認 ■</title></head><body>確認</body></html>', cookies: ['PON=abc; path=/'] },
    { html: '<html><head><title>書きこみました。</title></head><body>ok</body></html>' }
  ], 'shift_jis');
  const result = await postNewThread({ boardUrl: 'https://bbs.jpnkn.com/sapio/', title: 't', body: 'b' }, { fetch: board.fetch });
  assert.equal(result.ok, true);
  assert.equal(board.calls.length, 2);
  assert.equal(board.calls[1].headers.Cookie, 'PON=abc');
  assert.equal(decodeForm(board.calls[1].body, 'shift_jis').submit, '上記全てを承諾して書き込む');
});

test('board errors are reported, and bad input never reaches the network', async () => {
  const board = fakeBoard([{ html: '<html><head><title>ＥＲＲＯＲ！</title></head><body>ＥＲＲＯＲ：本文が長すぎます！</body></html>' }], 'shift_jis');
  const result = await postNewThread({ boardUrl: 'https://bbs.jpnkn.com/sapio/', title: 't', body: 'b' }, { fetch: board.fetch });
  assert.equal(result.ok, false);
  assert.match(result.message, /本文が長すぎます/);
  const never = async () => { throw new Error('should not be called'); };
  await assert.rejects(postNewThread({ boardUrl: 'https://bbs.jpnkn.com/sapio/', title: '  ', body: 'b' }, { fetch: never }), /スレタイ/);
  await assert.rejects(postNewThread({ boardUrl: 'https://bbs.jpnkn.com/sapio/', title: 't', body: '' }, { fetch: never }), /本文/);
  await assert.rejects(postNewThread({ boardUrl: 'javascript:alert(1)', title: 't', body: 'b' }, { fetch: never }), /板が分かりません/);
  assert.equal(readResult('<title>書きこみました</title>').ok, true);
});

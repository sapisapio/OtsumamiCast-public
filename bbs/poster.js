/**
 * 掲示板への書き込み（スレ立て）
 *
 * したらば（EUC-JP）と、2ch 形式の bbs.cgi を持つ掲示板（jpnkn など、Shift_JIS）に送る。
 * 宛先は parseBoardUrl で読めた板だけ。
 */

const { parseBoardUrl, toPlainText } = require('./thread-reader');

const TIMEOUT_MS = 15000;
const USER_AGENT = 'Monazilla/1.00 OtsumamiCast';
const LIMITS = { title: 100, name: 64, mail: 64, body: 4000 };

// ---------- Shift_JIS / EUC-JP への変換 ----------
// Node は「日本語へ戻す」（TextDecoder）しか持たないので、その表を逆引きして作る

const encoders = new Map();

function buildEncoder(encoding) {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const table = new Map();
  const add = (bytes) => {
    let char;
    try { char = decoder.decode(Uint8Array.from(bytes)); } catch { return; }
    if ([...char].length === 1 && !table.has(char)) table.set(char, bytes);
  };
  if (encoding === 'shift_jis') {
    for (let b = 0xa1; b <= 0xdf; b++) add([b]); // 半角カナ
    for (let lead = 0x81; lead <= 0xfc; lead++) {
      if (lead > 0x9f && lead < 0xe0) continue;
      for (let trail = 0x40; trail <= 0xfc; trail++) if (trail !== 0x7f) add([lead, trail]);
    }
  } else {
    for (let b = 0xa1; b <= 0xdf; b++) add([0x8e, b]); // 半角カナ
    for (let lead = 0xa1; lead <= 0xfe; lead++) {
      for (let trail = 0xa1; trail <= 0xfe; trail++) add([lead, trail]);
    }
  }
  return table;
}

/**
 * 文字列を Shift_JIS / EUC-JP のバイト列にする。表せない文字（絵文字など）は &#数字; にする
 * @returns {number[]}
 */
function encodeText(text, encoding) {
  if (!encoders.has(encoding)) encoders.set(encoding, buildEncoder(encoding));
  const table = encoders.get(encoding);
  const bytes = [];
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (table.has(char)) bytes.push(...table.get(char));
    else for (const c of `&#${code};`) bytes.push(c.charCodeAt(0));
  }
  return bytes;
}

/** フォームの値を、その掲示板の文字コードで URL エンコードする */
function encodeForm(fields, encoding) {
  return Object.entries(fields).map(([key, value]) => {
    const encoded = encodeText(value ?? '', encoding).map((b) => {
      const c = String.fromCharCode(b);
      if (/[A-Za-z0-9*\-._]/.test(c)) return c;
      if (b === 0x20) return '+';
      return `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }).join('');
    return `${key}=${encoded}`;
  }).join('&');
}

// ---------- 送信 ----------

function clean(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').slice(0, max);
}

/** 掲示板の返事（HTML）から、成功か・知らせたい文を読み取る */
function readResult(html) {
  const title = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '';
  const text = toPlainText((/<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] || html).replace(/\s+/g, ' ')).trim();
  if (/書き?込み確認|書込確認/.test(title + text) && !/書きこみました|書き込みました/.test(title)) return { confirm: true };
  if (/ＥＲＲＯＲ|ERROR|エラー/i.test(title) || /ＥＲＲＯＲ：|ERROR:/i.test(text)) {
    return { ok: false, message: text.slice(0, 300) || title };
  }
  if (/書きこみました|書き込みました|書き込み完了|書きこみが終わりました/.test(title + text)) return { ok: true };
  return { ok: false, message: (text || title).slice(0, 300) || '掲示板の返事を読み取れませんでした' };
}

function cookiesFrom(response, jar) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  for (const line of list) {
    const pair = String(line).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

/**
 * スレッドを立てる
 * @param {{boardUrl: string, title: string, name?: string, mail?: string, body: string}} input
 * @returns {Promise<{ok: boolean, message?: string}>}
 */
async function postNewThread(input, { fetch: fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const board = parseBoardUrl(input?.boardUrl);
  if (!board) throw new Error('スレを立てる板が分かりません');
  const title = clean(input.title, LIMITS.title).replace(/\n/g, ' ').trim();
  const body = clean(input.body, LIMITS.body).trim();
  if (!title) throw new Error('スレタイを入れてください');
  if (!body) throw new Error('本文を入れてください');
  const name = clean(input.name, LIMITS.name).replace(/\n/g, ' ');
  const mail = clean(input.mail, LIMITS.mail).replace(/\n/g, ' ');
  const time = String(Math.floor(now() / 1000) - 60);

  let url;
  let fields;
  if (board.style === 'shitaraba') {
    const [, dir, bbs] = /\/([^/]+)\/(\d+)\/$/.exec(board.boardUrl);
    url = `https://jbbs.shitaraba.net/bbs/write.cgi/${dir}/${bbs}/`;
    fields = { DIR: dir, BBS: bbs, TIME: time, SUBJECT: title, NAME: name, MAIL: mail, MESSAGE: body, submit: '新規スレッド作成' };
  } else {
    const origin = new URL(board.boardUrl).origin;
    const bbs = new URL(board.boardUrl).pathname.split('/').filter(Boolean)[0];
    url = `${origin}/test/bbs.cgi`;
    fields = { bbs, time, subject: title, FROM: name, mail, MESSAGE: body, submit: '新規スレッド作成' };
  }

  const jar = new Map();
  for (let attempt = 0; attempt < 2; attempt++) {
    const headers = {
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: board.boardUrl
    };
    if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: encodeForm(fields, board.encoding),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    cookiesFrom(response, jar);
    // 書き込み後に転送する掲示板もある
    if (response.status >= 300 && response.status < 400) return { ok: true };
    const html = new TextDecoder(board.encoding).decode(Buffer.from(await response.arrayBuffer()));
    const result = readResult(html);
    // 初めての書き込みで「確認」画面が出たら、受け取った Cookie を付けてもう一度送る
    if (result.confirm && attempt === 0) {
      if (board.style !== 'shitaraba') fields.submit = '上記全てを承諾して書き込む';
      continue;
    }
    if (result.confirm) return { ok: false, message: '書き込みの確認画面から進めませんでした' };
    return result;
  }
  return { ok: false, message: '書き込めませんでした' };
}

module.exports = { postNewThread, encodeText, encodeForm, readResult, LIMITS };

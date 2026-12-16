/**
 * 掲示板のスレッド取得（レスビューワ用）
 *
 * したらば（rawmode.cgi）と、2ch 形式の dat を出す掲示板（jpnkn など）に対応する。
 * 2回目以降は差分だけを取りに行く。
 */

const MAX_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 10000;
const USER_AGENT = 'Monazilla/1.00 OtsumamiCast';

const SHITARABA_THREAD = /^https?:\/\/jbbs\.(?:shitaraba\.net|livedoor\.jp)\/bbs\/(?:read|rawmode)\.cgi\/(\w+)\/(\d+)\/(\d+)/i;
const SHITARABA_BOARD = /^https?:\/\/jbbs\.(?:shitaraba\.net|livedoor\.jp)\/(\w+)\/(\d+)\/?(?:[?#].*)?$/i;
const NICHAN_THREAD = /^(https?:\/\/[^/]+)\/(?:[^/]+\/)*read\.cgi\/(\w+)\/(\d+)/i;
const NICHAN_BOARD = /^(https?:\/\/[^/]+)\/(\w+)\/?(?:[?#].*)?$/i;

/**
 * スレッドの URL を解析する。対応していなければ null
 */
function parseThreadUrl(input) {
  const url = String(input || '').trim();
  let m = SHITARABA_THREAD.exec(url);
  if (m) {
    const [, dir, bbs, key] = m;
    const base = 'https://jbbs.shitaraba.net';
    return {
      style: 'shitaraba', key, dir, bbs, encoding: 'euc-jp',
      threadUrl: `${base}/bbs/read.cgi/${dir}/${bbs}/${key}/`,
      rawUrl: `${base}/bbs/rawmode.cgi/${dir}/${bbs}/${key}/`,
      boardUrl: `${base}/${dir}/${bbs}/`,
      settingUrl: `${base}/bbs/api/setting.cgi/${dir}/${bbs}/`
    };
  }
  m = NICHAN_THREAD.exec(url);
  if (m) {
    const [, origin, board, key] = m;
    return {
      style: 'nichan', key, board, encoding: 'shift_jis',
      threadUrl: `${origin}/test/read.cgi/${board}/${key}/`,
      rawUrl: `${origin}/${board}/dat/${key}.dat`,
      boardUrl: `${origin}/${board}/`
    };
  }
  return null;
}

/**
 * 板の URL を解析する。対応していなければ null
 */
function parseBoardUrl(input) {
  const url = String(input || '').trim();
  let m = SHITARABA_BOARD.exec(url);
  if (m) {
    const [, dir, bbs] = m;
    return {
      style: 'shitaraba', encoding: 'euc-jp',
      boardUrl: `https://jbbs.shitaraba.net/${dir}/${bbs}/`,
      subjectUrl: `https://jbbs.shitaraba.net/${dir}/${bbs}/subject.txt`,
      threadUrl: (key) => `https://jbbs.shitaraba.net/bbs/read.cgi/${dir}/${bbs}/${key}/`
    };
  }
  m = NICHAN_BOARD.exec(url);
  if (m) {
    const [, origin, board] = m;
    return {
      style: 'nichan', encoding: 'shift_jis',
      boardUrl: `${origin}/${board}/`,
      subjectUrl: `${origin}/${board}/subject.txt`,
      threadUrl: (key) => `${origin}/test/read.cgi/${board}/${key}/`
    };
  }
  return null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    const value = ENTITIES[name.toLowerCase()];
    return value === undefined ? all : value;
  });
}

/**
 * 掲示板の HTML 断片を表示用の文字列にする（タグは残さない）
 */
function toPlainText(html) {
  return decodeEntities(String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\s*<br\s*\/?>\s?/gi, '\n')
    .replace(/<[^>]*>/g, ''))
    .replace(/^ /, '')
    .replace(/ $/, '');
}

/**
 * dat / rawmode の1行を1レスにする。読めない行は null
 */
function parseLine(style, line, number) {
  const values = line.split('<>');
  if (style === 'shitaraba') {
    if (values.length < 7) return null;
    const parsed = parseInt(values[0], 10);
    return {
      number: Number.isFinite(parsed) ? parsed : number,
      name: toPlainText(values[1]),
      mail: toPlainText(values[2]),
      date: values[3].trim(),
      body: toPlainText(values[4]),
      title: toPlainText(values[5]),
      id: values[6].trim()
    };
  }
  if (values.length < 5) return null;
  const [date, ...rest] = values[2].split(' ID:');
  return {
    number,
    name: toPlainText(values[0]),
    mail: toPlainText(values[1]),
    date: date.trim(),
    body: toPlainText(values[3]),
    title: toPlainText(values[4]),
    id: rest.join(' ID:').trim()
  };
}

function deletedResponse(number) {
  return { number, name: '＜削除＞', mail: '', date: '', body: '＜削除＞', title: '', id: '', deleted: true };
}

function charsetOf(response, fallback) {
  const match = /charset=([\w-]+)/i.exec(response.headers.get('content-type') || '');
  if (!match) return fallback;
  const name = match[1].toLowerCase();
  if (name === 'utf-8' || name === 'utf8') return 'utf-8';
  if (name.includes('euc')) return 'euc-jp';
  if (name.includes('shift') || name.includes('sjis') || name.includes('windows-31j')) return 'shift_jis';
  return fallback;
}

async function readBody(response) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BYTES) throw new Error('データが大きすぎます');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_BYTES) throw new Error('データが大きすぎます');
  return buffer;
}

const MAX_REDIRECTS = 3;

/** この PC・家庭内ネットワーク・リンクローカルのアドレスか（転送先として許さない） */
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (/^(fc|fd|fe8|fe9|fea|feb)/.test(host) && host.includes(':')) return true;
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * 掲示板へ取りに行く。転送（リダイレクト）は3回まで、http / https の外部のサーバーにだけたどる。
 * 掲示板サーバーがこの PC（おつまみキャストの管理用の入り口など）や家庭内の機器へ
 * 転送させても読みに行かない。
 */
async function request(fetchImpl, url, headers = {}) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let current = url;
  for (let hop = 0; ; hop++) {
    const response = await fetchImpl(current, {
      headers: { 'User-Agent': USER_AGENT, ...headers },
      redirect: 'manual',
      signal
    });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location) return response;
    await response.body?.cancel?.().catch(() => {});
    if (hop >= MAX_REDIRECTS) throw new Error('転送が多すぎます');
    const next = new URL(location, current);
    if (!['http:', 'https:'].includes(next.protocol) || isPrivateHost(next.hostname)) {
      throw new Error('掲示板サーバーが許可されていない場所へ転送しようとしました');
    }
    current = next.href;
  }
}

/**
 * 1つのスレッドを読む。update() を呼ぶたびに新しいレスだけを返す
 */
class ThreadReader {
  constructor(url, { fetch: fetchImpl = globalThis.fetch } = {}) {
    this.target = parseThreadUrl(url);
    if (!this.target) throw new Error('対応していない URL です');
    this.fetch = fetchImpl;
    this.responses = [];
    this.bytes = 0;
    this.datCount = 0; // this.bytes までに含まれるレスの数（Fast で先に届いたレスは含まない）
    this.lastModified = null;
    this.title = '';
    this.threadStop = 1000;
  }

  /**
   * Fast で届いたレスを足す。続きの番号でなければ足さずに false（HTTP で取り直す）
   */
  appendFromFast(res) {
    if (res.number <= this.responses.length) return true;
    if (res.number !== this.responses.length + 1) return false;
    this.append([res]);
    return true;
  }

  get info() {
    return {
      url: this.target.threadUrl,
      boardUrl: this.target.boardUrl,
      style: this.target.style,
      title: this.title,
      count: this.responses.length,
      threadStop: this.threadStop
    };
  }

  /**
   * 新しいレスを取得する
   * @returns {{ reset: boolean, responses: object[] }} reset が true のときは responses が全レス
   */
  async update() {
    if (this.target.style === 'shitaraba') return this.updateShitaraba();
    return this.updateDat();
  }

  async loadThreadStop() {
    if (this.threadStopLoaded) return;
    this.threadStopLoaded = true;
    try {
      const response = await request(this.fetch, this.target.settingUrl);
      if (!response.ok) return;
      const text = new TextDecoder('euc-jp').decode(await readBody(response));
      const found = /BBS_THREAD_STOP=(\d+)/.exec(text);
      if (found && Number(found[1]) > 0) this.threadStop = Number(found[1]);
    } catch { /* 取れなければ 1000 のまま */ }
  }

  async updateShitaraba() {
    await this.loadThreadStop();
    const next = this.responses.length + 1;
    const url = this.responses.length ? `${this.target.rawUrl}${next}-` : this.target.rawUrl;
    const response = await request(this.fetch, url);
    if (!response.ok) throw new Error(`取得できませんでした（HTTP ${response.status}）`);
    const text = new TextDecoder(charsetOf(response, 'euc-jp')).decode(await readBody(response));
    const added = [];
    let number = next;
    for (const line of text.split('\n')) {
      if (!line) continue;
      const res = parseLine('shitaraba', line, number);
      if (!res || res.number < number) continue;
      while (res.number > number) added.push(deletedResponse(number++));
      added.push(res);
      number++;
    }
    return this.append(added);
  }

  async updateDat() {
    const ranged = this.bytes > 0;
    const headers = {};
    if (ranged) {
      headers.Range = `bytes=${this.bytes - 1}-`;
      if (this.lastModified) headers['If-Modified-Since'] = this.lastModified;
    }
    const response = await request(this.fetch, this.target.rawUrl, headers);
    if (response.status === 304) return { reset: false, responses: [] };
    if (response.status === 416) return this.reload();
    if (!response.ok) throw new Error(`取得できませんでした（HTTP ${response.status}）`);
    const buffer = await readBody(response);
    this.lastModified = response.headers.get('last-modified') || this.lastModified;

    if (ranged && response.status === 206) {
      // 前回の最後の改行から取り直す。改行でなければ途中のレスが消された（あぼーん）
      if (buffer[0] !== 0x0a) return this.reload();
      const body = buffer.subarray(1);
      const end = body.lastIndexOf(0x0a) + 1;
      this.bytes += end;
      const parsed = this.parseDat(body.subarray(0, end), charsetOf(response, this.target.encoding), this.datCount + 1);
      this.datCount += parsed.length;
      // Fast で先に届いた分は足さない
      return this.append(parsed.filter((res) => res.number > this.responses.length));
    }

    // 全体が返ってきた
    const end = buffer.lastIndexOf(0x0a) + 1;
    const all = this.parseDat(buffer.subarray(0, end), charsetOf(response, this.target.encoding), 1);
    this.bytes = end;
    this.datCount = all.length;
    if (ranged && all.length >= this.responses.length) {
      return this.append(all.slice(this.responses.length));
    }
    this.responses = [];
    this.append(all);
    return { reset: true, responses: this.responses.slice() };
  }

  async reload() {
    this.datCount = 0;
    this.bytes = 0;
    this.lastModified = null;
    this.responses = [];
    const result = await this.updateDat();
    return { reset: true, responses: result.reset ? result.responses : this.responses.slice() };
  }

  parseDat(buffer, encoding, firstNumber) {
    const text = new TextDecoder(encoding).decode(buffer);
    const list = [];
    let number = firstNumber;
    for (const line of text.split('\n')) {
      if (!line) continue;
      const res = parseLine('nichan', line, number);
      if (res) {
        list.push(res);
        number++;
      }
    }
    return list;
  }

  append(added) {
    const reset = this.responses.length === 0;
    this.responses.push(...added);
    if (!this.title && this.responses.length) this.title = this.responses[0].title;
    return { reset, responses: reset ? this.responses.slice() : added };
  }
}

/**
 * 板のスレッド一覧を取得する
 */
async function fetchThreadList(url, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const board = parseBoardUrl(url);
  if (!board) throw new Error('対応していない URL です');
  const response = await request(fetchImpl, board.subjectUrl);
  if (!response.ok) throw new Error(`取得できませんでした（HTTP ${response.status}）`);
  const text = new TextDecoder(charsetOf(response, board.encoding)).decode(await readBody(response));
  const pattern = board.style === 'shitaraba' ? /^(\d+)\.cgi,(.*)\((\d+)\)\s*$/ : /^(\d+)\.dat<>(.*)\((\d+)\)\s*$/;
  const threads = [];
  const seen = new Set();
  for (const line of text.split('\n')) {
    const m = pattern.exec(line);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    threads.push({ key: m[1], title: toPlainText(m[2]).trim(), count: Number(m[3]), url: board.threadUrl(m[1]) });
  }
  return { boardUrl: board.boardUrl, threads };
}

module.exports = { parseThreadUrl, parseBoardUrl, parseLine, toPlainText, ThreadReader, fetchThreadList };

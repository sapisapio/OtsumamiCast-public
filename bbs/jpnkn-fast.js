/**
 * jpnkn Fast（MQTT による新着配信）の受信
 *
 * 公式の開発者向け仕様（https://doc.bbs.jpnkn.com/dev.html）に従い、
 * 板ごとのトピック bbs/板ID を読み取り専用で購読する。
 */

const { EventEmitter } = require('events');
const { parseLine } = require('./thread-reader');

const SERVERS = [
  { host: 'bbs.jpnkn.com', port: 1883 },
  { host: 'a.mq.jpnkn.com', port: 1884 } // 公式の代替サーバー
];
const CREDENTIALS = { username: 'genkai', password: '7144' };
const BOARD_ID = /^[A-Za-z0-9_-]+$/;
const MAX_PAYLOAD = 1024 * 1024;

/**
 * jpnkn のスレッド URL・板 URL・板 ID を解析する。jpnkn でなければ null
 * @param {boolean} boardOnly true なら、スレッド URL でも板全体として扱う
 * @returns {{board: string, thread: string|null, boardUrl: string} | null}
 */
function parseFastTarget(input, boardOnly) {
  const text = String(input || '').trim();
  if (boardOnly && BOARD_ID.test(text)) return { board: text, thread: null, boardUrl: `https://bbs.jpnkn.com/${text}/` };
  let url;
  try { url = new URL(text); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.hostname.toLowerCase() !== 'bbs.jpnkn.com' || url.port || url.username) return null;
  const thread = /^\/test\/read\.cgi\/([A-Za-z0-9_-]+)\/(\d+)(?:\/.*)?$/.exec(url.pathname);
  if (thread) {
    return { board: thread[1], thread: boardOnly ? null : thread[2], boardUrl: `https://bbs.jpnkn.com/${thread[1]}/` };
  }
  const board = /^\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (boardOnly && board) return { board: board[1], thread: null, boardUrl: `https://bbs.jpnkn.com/${board[1]}/` };
  return null;
}

/**
 * 配信されたメッセージを1レスにする。おかしなものは null
 * @returns {{board: string, thread: string, number: number, key: string, res: object} | null}
 */
function parseFastMessage(topic, payload) {
  if (!payload || payload.length > MAX_PAYLOAD) return null;
  let data;
  try { data = JSON.parse(String(payload)); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const board = data.bbsid;
  const thread = String(data.threadkey ?? '');
  const number = Number(data.no);
  let body = data.body;
  if (typeof board !== 'string' || !BOARD_ID.test(board) || topic !== `bbs/${board}`) return null;
  if (!/^\d+$/.test(thread) || !Number.isInteger(number) || number <= 0 || typeof body !== 'string') return null;
  const fields = body.split('<>').length;
  if (fields < 4) return null;
  // dat の行は最後に「<>スレタイ」が付く（2番目以降は空）。無い形でも読めるようにする
  if (fields === 4) body += '<>';
  const res = parseLine('nichan', body, number);
  if (!res) return null;
  return { board, thread, number, key: `${board}/${thread}/${number}`, res };
}

/**
 * 1つの板を購読し続ける。切れたら間隔を空けて、公式の2つのサーバーを交互に試す
 *
 * events: 'state' ({connected: boolean, text: string}), 'message' (parseFastMessage の結果)
 */
class FastClient extends EventEmitter {
  constructor(board, { connect = require('mqtt').connect, servers = SERVERS, retryDelay = (n) => Math.min(30000, 3000 * n) } = {}) {
    super();
    if (!BOARD_ID.test(String(board))) throw new Error('板 ID が正しくありません');
    this.board = board;
    this.connect = connect;
    this.servers = servers;
    this.retryDelay = retryDelay;
    this.failures = 0;
    this.stopped = true;
    this.client = null;
    this.timer = null;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    const client = this.client;
    this.client = null;
    client?.removeAllListeners();
    client?.on('error', () => {});
    client?.end(true);
  }

  open() {
    if (this.stopped) return;
    const server = this.servers[this.failures % this.servers.length];
    this.emit('state', { connected: false, text: 'Fast 接続中…' });
    const client = this.connect({
      protocol: 'mqtt',
      host: server.host,
      port: server.port,
      ...CREDENTIALS,
      clientId: `otsumamicast-${Math.random().toString(16).slice(2, 12)}`,
      clean: true,
      protocolVersion: 4,
      keepalive: 30,
      connectTimeout: 8000,
      reconnectPeriod: 0 // 再接続は自分で行い、サーバーを切り替える
    });
    this.client = client;
    let settled = false;
    const fail = (reason) => {
      if (settled || client !== this.client) return;
      settled = true;
      this.client = null;
      client.removeAllListeners();
      client.on('error', () => {});
      client.end(true);
      if (this.stopped) return;
      this.failures++;
      const delay = this.retryDelay(this.failures);
      this.emit('state', { connected: false, text: `Fast 再接続待ち（${reason}）` });
      this.timer = setTimeout(() => this.open(), delay);
    };
    client.on('connect', () => {
      client.subscribe(`bbs/${this.board}`, { qos: 0 }, (error, granted) => {
        if (client !== this.client) return;
        if (error || !granted?.length || granted.some((g) => g.qos >= 128)) {
          fail('購読できませんでした');
          return;
        }
        this.failures = 0;
        this.emit('state', { connected: true, text: 'Fast 受信中' });
      });
    });
    client.on('message', (topic, payload, packet) => {
      if (client !== this.client || packet?.retain) return;
      const message = parseFastMessage(topic, payload);
      if (message) this.emit('message', message);
    });
    client.on('error', (error) => fail(error?.code || error?.message || 'エラー'));
    client.on('close', () => fail('切断'));
    client.on('offline', () => fail('オフライン'));
  }
}

module.exports = { SERVERS, parseFastTarget, parseFastMessage, FastClient };

/**
 * レスビューワで開いているもの（1つのスレ、または jpnkn の板全体）の受信
 *
 * - スレ：最初は HTTP で全部読み、以後は差分。jpnkn なら Fast でも受け取り、
 *   Fast がつながっている間の HTTP は、番号の抜けと再接続のときと1分ごとの照合だけにする。
 * - 板全体（jpnkn Fast）：板の全スレの新着を届いた順に並べる。過去のレスは取らない。
 */

const { ThreadReader, fetchThreadList } = require('./thread-reader');
const { FastClient, parseFastTarget } = require('./jpnkn-fast');

const RECONCILE_MS = 60000;
const SEEN_LIMIT = 20000;
const TITLE_REFRESH_MS = 30000;

class FeedSession {
  /**
   * @param {object} options
   * @param {(channel: string, payload: object) => void} options.send 画面へ知らせる
   * @param {(board: string) => FastClient} [options.createFast]
   * @param {Function} [options.fetch]
   */
  constructor({ send, createFast = (board) => new FastClient(board), fetch = globalThis.fetch, now = Date.now }) {
    this.send = send;
    this.createFast = createFast;
    this.fetch = fetch;
    this.now = now;
    this.kind = null;
    this.reader = null;
    this.fast = null;
    this.fastTarget = null;
    this.fastConnected = false;
    this.live = true;
  }

  /**
   * スレを開く
   * @param {string} url
   * @param {{useFast: boolean, live: boolean}} options
   */
  async openThread(url, { useFast, live }) {
    const reader = new ThreadReader(url, { fetch: this.fetch });
    const result = await reader.update();
    this.close();
    this.kind = 'thread';
    this.reader = reader;
    this.live = live;
    this.needsRecovery = false;
    this.lastReconcile = this.now();
    const target = useFast ? parseFastTarget(reader.target.threadUrl, false) : null;
    this.fastTarget = target;
    this.syncFast();
    return { kind: 'thread', info: this.info, responses: result.responses };
  }

  /**
   * jpnkn の板全体を Fast で受け取り始める
   */
  async openBoard(input, { live }) {
    const target = parseFastTarget(input, true);
    if (!target) throw new Error('jpnkn の板 ID か板の URL を入れてください');
    this.close();
    this.kind = 'board';
    this.live = live;
    this.fastTarget = target;
    this.ordinal = 0;
    this.seen = new Set();
    this.seenOrder = [];
    this.titles = new Map();
    this.lastTitleRefresh = 0;
    await this.refreshTitles();
    this.syncFast();
    return { kind: 'feed', info: this.info, responses: [] };
  }

  get info() {
    if (this.kind === 'board') {
      return {
        url: this.fastTarget.boardUrl, boardUrl: this.fastTarget.boardUrl, feed: true,
        title: `${this.fastTarget.board} — Fast板全部`, count: this.ordinal, threadStop: 0, fast: this.fastInfo
      };
    }
    if (this.kind === 'thread') return { ...this.reader.info, fast: this.fastInfo };
    return null;
  }

  get fastInfo() {
    if (!this.fastTarget) return null;
    return { connected: this.fastConnected, text: this.fastText || (this.live ? 'Fast 接続中…' : 'Fast 停止中') };
  }

  /** 自動更新の ON / OFF。OFF なら Fast も止める */
  setLive(live) {
    this.live = !!live;
    this.syncFast();
  }

  syncFast() {
    const want = this.live && this.fastTarget;
    if (want && !this.fast) {
      const fast = this.createFast(this.fastTarget.board);
      this.fast = fast;
      fast.on('state', (state) => {
        if (fast !== this.fast) return;
        const wasConnected = this.fastConnected;
        this.fastConnected = state.connected;
        this.fastText = state.text;
        // つながったら、切れている間の分を HTTP で補う
        if (state.connected && !wasConnected && this.kind === 'thread') this.needsRecovery = true;
        this.send('bbs-fast-state', this.fastInfo);
      });
      fast.on('message', (message) => {
        if (fast === this.fast) this.receive(message);
      });
      fast.start();
    } else if (!want && this.fast) {
      this.stopFast();
      this.send('bbs-fast-state', this.fastInfo);
    }
  }

  stopFast() {
    this.fast?.stop();
    this.fast = null;
    this.fastConnected = false;
    this.fastText = null;
  }

  receive(message) {
    if (message.board !== this.fastTarget?.board) return;
    if (this.kind === 'thread') {
      if (message.thread !== this.fastTarget.thread) return;
      const before = this.reader.responses.length;
      if (!this.reader.appendFromFast(message.res)) {
        // 番号が飛んだ。次の更新で HTTP から取り直す
        this.needsRecovery = true;
        this.send('bbs-recover', {});
        return;
      }
      if (this.reader.responses.length > before) {
        this.send('bbs-push', { info: this.info, responses: [message.res] });
      }
      return;
    }
    if (this.kind === 'board') {
      if (this.seen.has(message.key)) return; // 再接続や再配信で同じレスが来ることがある
      this.seen.add(message.key);
      this.seenOrder.push(message.key);
      if (this.seenOrder.length > SEEN_LIMIT) this.seen.delete(this.seenOrder.shift());
      if (message.number === 1 && message.res.title) this.titles.set(message.thread, message.res.title);
      if (!this.titles.has(message.thread)) this.refreshTitles();
      this.ordinal++;
      const res = {
        ...message.res,
        number: this.ordinal,
        sourceNumber: message.number,
        sourceUrl: `https://bbs.jpnkn.com/test/read.cgi/${message.board}/${message.thread}/`,
        sourceTitle: this.titles.get(message.thread) || ''
      };
      this.send('bbs-push', { info: this.info, responses: [res] });
    }
  }

  async refreshTitles() {
    if (this.now() - this.lastTitleRefresh < TITLE_REFRESH_MS) return;
    this.lastTitleRefresh = this.now();
    try {
      const list = await fetchThreadList(this.fastTarget.boardUrl, { fetch: this.fetch });
      for (const thread of list.threads) this.titles.set(thread.key, thread.title);
    } catch { /* スレタイが出ないだけ */ }
  }

  /**
   * 定期更新。Fast で受け取れている間は HTTP を控える
   */
  async update() {
    if (this.kind === 'board') return { info: this.info, reset: false, responses: [] };
    if (this.kind !== 'thread') return null;
    if (this.fast && this.fastConnected && !this.needsRecovery && this.now() - this.lastReconcile < RECONCILE_MS) {
      return { info: this.info, reset: false, responses: [] };
    }
    this.needsRecovery = false;
    this.lastReconcile = this.now();
    const result = await this.reader.update();
    return { info: this.info, reset: result.reset, responses: result.responses };
  }

  close() {
    this.stopFast();
    this.kind = null;
    this.reader = null;
    this.fastTarget = null;
  }
}

module.exports = { FeedSession, RECONCILE_MS };

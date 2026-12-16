// 動画リクエスト：リスナー（と、選べば掲示板のレス）から届いた YouTube を、表示部で順番に流す。
// リスナーの画面では YouTube を読み込まない。題名はこのPCが YouTube の公開情報（oEmbed）から取る。
// 送られた時：URL・動画があるか・埋め込みが許されているかを確かめる。
// 流す番の時：表示部が読み込み、長さ・ライブ配信・15秒たっても始まらないかを確かめて、だめなら飛ばす。
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { readJsonSafe, atomicWriteJson, afterPrevious } = require('./json-store');
const { ReplyTracker } = require('./reply-tracker');

const LIMITS = { queue: 10, rejected: 5, startMs: 15000, title: 100 };
const MINUTES = [10, 15, 30, 60, 120, 0];
const CORNERS = ['center', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const SIZES = [30, 50, 70, 100];
const DEFAULTS = { accepting: false, maxMinutes: 30, fromBbs: false, corner: 'top-right', size: 50, volume: 60, muted: false };
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
// 埋め込みの再生器が返す番号ごとの理由
const PLAYER_ERRORS = { 2: '動画の指定が正しくありません', 5: 'この動画は再生できません', 100: '動画が見つからないか、非公開です', 101: '埋め込みが許可されていない動画です', 150: '埋め込みが許可されていない動画です' };

/** YouTube の URL から動画の番号を取り出す（watch・youtu.be・shorts・embed・live） */
function parseVideoId(input) {
  if (typeof input !== 'string' || input.length > 300) return null;
  let url;
  try { url = new URL(input.trim()); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) || !HOSTS.has(url.hostname.toLowerCase())) return null;
  const host = url.hostname.toLowerCase();
  let id = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1];
  else if (url.pathname === '/watch') id = url.searchParams.get('v');
  else {
    const [, kind, value] = url.pathname.split('/');
    if (['shorts', 'embed', 'live'].includes(kind)) id = value;
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

/** 文の中の最初の YouTube の URL（掲示板のレス用。先頭の1つだけ） */
function firstVideoId(text) {
  if (typeof text !== 'string') return null;
  const match = text.slice(0, 5000).match(/(?:h?ttps?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s<>"]*|shorts\/[^\s<>"]+|embed\/[^\s<>"]+|live\/[^\s<>"]+)|youtu\.be\/[^\s<>"]+)/i);
  if (!match) return null;
  const raw = match[0].replace(/^h?ttps?:\/\//i, '');
  return parseVideoId(`https://${raw}`);
}

const cleanTitle = value => typeof value === 'string'
  ? [...value.replace(/[\x00-\x1f\x7f]/g, ' ').trim()].slice(0, LIMITS.title).join('') : '';

/** 動画があり、埋め込みが許されているかを YouTube の公開情報で確かめ、題名を返す */
async function fetchVideoInfo(videoId, { fetch: fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  const target = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
  let response;
  try {
    response = await fetchImpl(target, { signal: AbortSignal.timeout(timeoutMs), credentials: 'omit', redirect: 'error' });
  } catch {
    throw Error('YouTube に確かめられませんでした。少し待ってから送ってください');
  }
  if (response.status === 401 || response.status === 403) throw Error('埋め込みが許可されていない動画です');
  if (response.status === 400 || response.status === 404) throw Error('動画が見つからないか、非公開です');
  if (!response.ok) throw Error('YouTube に確かめられませんでした。少し待ってから送ってください');
  const text = await response.text();
  if (text.length > 20000) throw Error('YouTube の返事が正しくありません');
  let data;
  try { data = JSON.parse(text); } catch { throw Error('YouTube の返事が正しくありません'); }
  return { title: cleanTitle(data?.title) || '（題名なし）' };
}

function validSettings(d) {
  return !!d && d.version === 1 && MINUTES.includes(d.maxMinutes) && typeof d.fromBbs === 'boolean'
    && (d.accepting === undefined || typeof d.accepting === 'boolean')
    && CORNERS.includes(d.corner) && SIZES.includes(d.size)
    && Number.isInteger(d.volume) && d.volume >= 0 && d.volume <= 100 && typeof d.muted === 'boolean';
}

class VideoRequest extends EventEmitter {
  constructor(manager, { read = readJsonSafe, write = atomicWriteJson, fetchInfo = fetchVideoInfo, now = Date.now,
    setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    super();
    Object.assign(this, { manager, read, write, fetchInfo, now, setTimer, clearTimer });
    this.enabled = true;
    this.hosting = manager.hasHost();
    this.session = 0;
    this.settings = { ...DEFAULTS };
    this.queue = [];
    this.current = null;
    this.rejected = [];
    this.pending = new Set();       // 確かめている途中の送り主（同じ送り主の二重送りを防ぐ）
    this.paused = false;
    this.seek = { seq: 0, to: 0 };
    this.progress = { position: 0, duration: 0 };
    this.revision = 0;
    this.file = null;
    this.startTimer = null;
    this.requests = new WeakMap();
    this.tracker = new ReplyTracker();  // 同じレスを二度リクエストにしない（読み直し・最初の読み込みも）
  }

  async initialize(file) {
    this.file = file;
    const result = await this.read(file, validSettings);
    if (result.corrupt) console.error('[動画リクエスト] 設定が壊れていたので退避し、初めの設定に戻しました');
    if (result.found) {
      const { version, ...settings } = result.data;
      this.settings = { ...DEFAULTS, ...settings };
    }
  }

  updateSettings(patch) {
    this.savingSettings = afterPrevious(this.savingSettings).then(async () => {
      const next = { ...this.settings, ...patch };
      if (this.file) await this.write(this.file, { version: 1, ...next });
      this.settings = next;
    });
    return this.savingSettings;
  }

  setEnabled(value) {
    if (typeof value !== 'boolean' || value === this.enabled) return;
    this.enabled = value;
    if (!value) this.resetSession();
    this.publish();
  }

  refreshHosting() {
    const hosting = this.manager.hasHost();
    if (hosting === this.hosting) return;
    this.hosting = hosting;
    if (!hosting) this.resetSession();
    this.publish();
  }

  resetSession() {
    this.session++;
    this.pending.clear();
    this.queue = [];
    this.stopCurrent();
  }

  // ---------- 見せる形 ----------
  item(entry) { return { id: entry.id, title: entry.title }; }

  hostSnapshot() {
    return {
      revision: this.revision, enabled: this.enabled, hosting: this.hosting, ...this.settings, paused: this.paused,
      limits: { queue: LIMITS.queue, minutes: MINUTES.slice(), corners: CORNERS.slice(), sizes: SIZES.slice() },
      current: this.current ? { ...this.item(this.current), from: this.current.from, state: this.current.state } : null,
      queue: this.queue.map(entry => ({ ...this.item(entry), from: entry.from })),
      rejected: this.rejected.map(entry => ({ ...entry })),
      progress: { ...this.progress }
    };
  }

  /** リスナー向け。自分の分には mine を付ける */
  listenerSnapshot(owner = '') {
    return {
      revision: this.revision, enabled: this.enabled, accepting: this.enabled && this.hosting && this.settings.accepting, maxMinutes: this.settings.maxMinutes,
      limit: LIMITS.queue,
      current: this.current ? { title: this.current.title, mine: !!owner && this.current.owner === owner } : null,
      queue: this.queue.map(entry => ({ ...this.item(entry), mine: !!owner && entry.owner === owner }))
    };
  }

  /** 表示部向け。流す動画と、位置・大きさ・音量・一時停止・シークの指示 */
  displaySnapshot() {
    const { corner, size, volume, muted } = this.settings;
    return {
      revision: this.revision, corner, size, volume, muted, paused: this.paused, seek: { ...this.seek },
      current: this.current ? { id: this.current.id, videoId: this.current.videoId, state: this.current.state } : null
    };
  }

  /** インジケーター向け（本体と同じ中身から、要る所だけ） */
  indicatorSnapshot() {
    const s = this.hostSnapshot();
    return { revision: s.revision, enabled: s.enabled, hosting: s.hosting, accepting: s.accepting, corner: s.corner, size: s.size, volume: s.volume,
      muted: s.muted, paused: s.paused, limits: s.limits, current: s.current, waiting: s.queue.length, progress: s.progress };
  }

  publish() {
    this.revision++;
    for (const ws of this.manager.clients?.keys?.() ?? []) this.send(ws);
    this.emit('changed', { host: this.hostSnapshot(), display: this.displaySnapshot(), indicator: this.indicatorSnapshot() });
  }

  ownerOf(ws) {
    const ip = this.manager.getClientIp?.(ws) || '';
    return ip ? `ip:${ip}` : '';
  }

  send(ws) {
    if (this.manager.clients?.get(ws)?.role !== 'viewer' || ws.readyState !== 1 || ws.bufferedAmount > 65536) return;
    this.manager.sendTo(ws, { type: 'video-request', state: this.listenerSnapshot(this.ownerOf(ws)) });
  }

  // ---------- 受け付け ----------
  reject(title, reason) {
    this.rejected.unshift({ title: title || '（題名なし）', reason, at: this.now() });
    this.rejected.length = Math.min(this.rejected.length, LIMITS.rejected);
  }

  hasRequest(owner) {
    return this.current?.owner === owner || this.queue.some(entry => entry.owner === owner);
  }

  checkRoom(owner, videoId) {
    if (!this.enabled) throw Error('動画リクエストは使えません');
    if (!this.hosting || !this.settings.accepting) throw Error('今はリクエストを受け付けていません');
    if (owner && (this.hasRequest(owner) || this.pending.has(owner))) throw Error('順番待ちに入れられるのは1回線につき1件までです');
    if (this.queue.length >= LIMITS.queue) throw Error(`順番待ちがいっぱいです（${LIMITS.queue}件まで）`);
    if (this.current?.videoId === videoId || this.queue.some(entry => entry.videoId === videoId)) throw Error('その動画はもう順番待ちにあります');
  }

  /** 1件受け付ける。だめなら理由を投げる */
  async add({ url, videoId = parseVideoId(url), owner, from }) {
    if (!videoId) throw Error('YouTube の動画の URL を送ってください');
    this.checkRoom(owner, videoId);
    const session = this.session;
    this.pending.add(owner);
    let info;
    try { info = await this.fetchInfo(videoId); }
    finally { if (session === this.session) this.pending.delete(owner); }
    // ホスト解除や機能停止をまたいだリクエストは、次の受付に持ち越さない。
    if (session !== this.session) throw Error('受付が終了しました');
    this.checkRoom(owner, videoId);
    const entry = { id: randomUUID(), videoId, title: info.title, owner, from };
    this.queue.push(entry);
    if (!this.current) this.advance(); else this.publish();
    return entry;
  }

  async handle(ws, message) {
    if (this.manager.clients?.get(ws)?.role !== 'viewer') return;
    const reply = (ok, text) => this.manager.sendTo(ws, { type: 'video-request-result', ok, message: text });
    if (message?.action === 'state') return this.send(ws);
    // 送る・取り消すは1秒に1回まで
    const now = this.now();
    if (now - (this.requests.get(ws) ?? -Infinity) < 1000) return message?.action === 'add' ? reply(false, '少し待ってから送ってください') : undefined;
    this.requests.set(ws, now);
    const owner = this.ownerOf(ws);
    if (!owner) return reply(false, '接続元を確かめられませんでした');
    if (message?.action === 'cancel') {
      const index = this.queue.findIndex(entry => entry.id === message.id && entry.owner === owner);
      if (index >= 0) { this.queue.splice(index, 1); this.publish(); }
      return;
    }
    if (message?.action !== 'add') return;
    try {
      const entry = await this.add({ url: message.url, owner, from: 'listener' });
      reply(true, `「${entry.title}」を順番待ちに入れました`);
    } catch (error) {
      reply(false, error.message);
    }
  }

  /** 掲示板の新着レス。選んだ時だけ、1レスにつき先頭の YouTube を1件 */
  observe({ info, responses, baseline = false } = {}) {
    if (!info || !Array.isArray(responses)) return;
    for (const res of responses) {
      // 選んでいない間に来たレスも既読にしておく（あとで選んだ時に古いレスを拾わない）
      if (!this.tracker.accept(info, res, baseline) || !this.settings.fromBbs) continue;
      const videoId = firstVideoId(res?.body);
      const raw = info.feed ? res?.sourceNumber : res?.number;
      const number = Number.isSafeInteger(raw) ? raw : null;
      if (!videoId) continue;
      this.add({ videoId, owner: '', from: number ? `bbs:${number}` : 'bbs' }).catch(error => {
        // 受付を止めている・いっぱいなどは黙って捨てる。動画そのものがだめなら記録に残す
        if (!/受け付けていません|受付が終了しました|使えません|いっぱい|もう順番待ち/.test(error.message)) { this.reject('', `掲示板 >>${number ?? '?'}：${error.message}`); this.publish(); }
      });
    }
  }

  // ---------- 流す ----------
  clearStartTimer() {
    if (this.startTimer) this.clearTimer(this.startTimer);
    this.startTimer = null;
  }

  stopCurrent() {
    this.clearStartTimer();
    this.current = null;
    this.paused = false;
    this.progress = { position: 0, duration: 0 };
  }

  advance() {
    this.stopCurrent();
    const next = this.queue.shift();
    if (next) {
      this.current = { ...next, state: 'loading' };
      const id = next.id;
      this.startTimer = this.setTimer(() => {
        if (this.current?.id !== id || this.current.state !== 'loading') return;
        this.reject(this.current.title, '読み込めませんでした（15秒たっても始まりません）');
        this.advance();
      }, LIMITS.startMs);
      this.startTimer?.unref?.();
    }
    this.publish();
  }

  /** 表示部からの知らせ */
  report(event) {
    const current = this.current;
    if (!current || !event || event.id !== current.id) return;
    const duration = Number.isFinite(event.duration) && event.duration >= 0 ? event.duration : this.progress.duration;
    const position = Number.isFinite(event.position) && event.position >= 0 ? event.position : this.progress.position;
    if (event.kind === 'error') {
      this.reject(current.title, PLAYER_ERRORS[event.code] || '再生できませんでした');
      return this.advance();
    }
    if (event.kind === 'ended') return this.advance();
    if (event.kind === 'playing' && current.state === 'loading') {
      if (event.live === true) { this.reject(current.title, 'ライブ配信は流せません'); return this.advance(); }
      if (this.settings.maxMinutes > 0 && duration > this.settings.maxMinutes * 60) {
        this.reject(current.title, `長さが上限（${this.settings.maxMinutes}分）を超えています`);
        return this.advance();
      }
      if (!(duration > 0)) return;
      this.clearStartTimer();
      current.state = 'playing';
      this.progress = { position, duration };
      return this.publish();
    }
    if (event.kind === 'progress' && current.state === 'playing') {
      this.progress = { position, duration };
      // 1秒ごとの進み具合は本体とインジケーターだけに送る（リスナーには送らない）
      this.emit('progress', { id: current.id, ...this.progress });
    }
  }

  // ---------- 配信者の操作（本体・インジケーター） ----------
  async action(action, value) {
    switch (action) {
      case 'accepting':
        if (typeof value !== 'boolean') throw Error('値が不正です');
        if (value && !this.enabled) throw Error('動画リクエストは使えません');
        await this.updateSettings({ accepting: value }); break;
      case 'skip':
        if (this.current) { this.advance(); return this.hostSnapshot(); }
        break;
      case 'pause':
        if (typeof value !== 'boolean') throw Error('値が不正です');
        this.paused = value; break;
      case 'seek':
        if (!this.current || this.current.state !== 'playing' || !Number.isFinite(value) || value < 0) throw Error('今は動かせません');
        this.seek = { seq: this.seek.seq + 1, to: Math.min(value, this.progress.duration || value) };
        this.progress = { ...this.progress, position: this.seek.to }; break;
      case 'remove': {
        const index = this.queue.findIndex(entry => entry.id === value);
        if (index >= 0) this.queue.splice(index, 1);
        break;
      }
      case 'volume':
        if (!Number.isInteger(value) || value < 0 || value > 100) throw Error('音量は0〜100です');
        await this.updateSettings({ volume: value }); break;
      case 'muted':
        if (typeof value !== 'boolean') throw Error('値が不正です');
        await this.updateSettings({ muted: value }); break;
      case 'corner':
        if (!CORNERS.includes(value)) throw Error('位置が不正です');
        await this.updateSettings({ corner: value }); break;
      case 'size':
        if (!SIZES.includes(value)) throw Error('大きさが不正です');
        await this.updateSettings({ size: value }); break;
      case 'maxMinutes':
        if (!MINUTES.includes(value)) throw Error('長さの上限が不正です');
        await this.updateSettings({ maxMinutes: value }); break;
      case 'fromBbs':
        if (typeof value !== 'boolean') throw Error('値が不正です');
        await this.updateSettings({ fromBbs: value }); break;
      default:
        throw Error('動画リクエストの操作が不正です');
    }
    this.publish();
    return this.hostSnapshot();
  }
}

module.exports = { VideoRequest, parseVideoId, firstVideoId, fetchVideoInfo, validSettings, LIMITS };

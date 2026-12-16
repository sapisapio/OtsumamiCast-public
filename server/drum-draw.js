const { EventEmitter } = require('node:events');
const { randomInt } = require('node:crypto');

const isChoice = item => typeof item === 'string' && item === item.trim() && item.length > 0 && [...item].length <= 80 && !/[\x00-\x1f\x7f]/.test(item);
const isList = items => Array.isArray(items) && items.length <= 10 && items.every(isChoice) && new Set(items).size === items.length;
const comparisonKey = item => item.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const shuffleMs = 1350;
const revealMs = 620;

// 表示面積に合わせ、配信者画面と表示部で同じ候補番号を同時に表示する。
function drawLayout(width, height, count) {
  const available = height - 61;
  const rows = Math.max(1, Math.floor((available + 3) / 27));
  const columns = rows < count && width >= 304 ? 2 : 1;
  const pageRows = rows * columns < count ? Math.max(1, Math.floor((available - 19 + 3) / 27)) : rows;
  return { columns, perPage: columns * pageRows };
}

class DrumDraw extends EventEmitter {
  constructor({ pick = randomInt, now = Date.now } = {}) {
    super();
    this.pick = pick;
    this.now = now;
    this.viewport = { width: 370, height: 345 };
    this.show = false;
    this.displayPreference = false;
    this.enabled = true;
    this.round = null;
    this.number = 0;
    this.revision = 0;
    this.timer = null;
  }

  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.publish();
  }

  layout() {
    const { width, height } = this.show ? this.viewport : { width: 370, height: 345 };
    return drawLayout(width, height, this.round?.options.length ?? 0);
  }

  snapshot(stream = false) {
    const active = this.round;
    const { columns, perPage } = this.layout();
    const round = this.enabled && active && (!stream || this.show) ? {
      number: active.number, count: active.options.length, phase: active.phase,
      page: Math.floor(active.anchor / perPage), columns, perPage,
      ...(active.phase === 'preview' ? { labels: active.options.slice() } : {}),
      ...(active.phase === 'shuffling' ? { startedAt: active.startedAt } : {}),
      ...(active.picked !== null ? { picked: active.picked, winner: active.order[active.picked] } : {}),
      ...(active.phase === 'complete' ? { labels: active.order.slice() } : {}),
    } : null;
    return stream ? { revision: this.revision, round } : { revision: this.revision, show: this.show, round };
  }

  publish() {
    this.revision++;
    const host = this.snapshot();
    this.emit('changed', { host, stream: this.snapshot(true) });
    return host;
  }

  async prepare(input) {
    if (!this.enabled) throw Error('抽選は停止中です');
    if (this.round && !['preview', 'complete'].includes(this.round.phase)) throw Error('現在の抽選が終わるまでお待ちください');
    if (!Array.isArray(input) || input.length < 2) throw Error('選択肢を2件以上入力してください');
    if (input.length > 10) throw Error('選択肢は10件までです');
    const options = input.map(value => typeof value === 'string' ? value.trim() : value);
    if (!isList(options) || new Set(options.map(comparisonKey)).size !== options.length) {
      throw Error('選択肢は重複なしで10件までです。1件は80文字までです');
    }
    this.show = this.displayPreference;
    this.round = { number: ++this.number, options, phase:'preview', picked:null, anchor:0 };
    return this.publish();
  }

  roundFor(number, phase) {
    if (!this.enabled) throw Error('抽選は停止中です');
    const round = this.round;
    if (!round || number !== round.number || (phase && phase !== round.phase)) throw Error('抽選の状態が変わりました');
    return round;
  }

  start(number) {
    const round = this.roundFor(number, 'preview');
    const order = round.options.slice();
    for (let index = order.length - 1; index > 0; index--) {
      const swap = this.pick(index + 1);
      [order[index], order[swap]] = [order[swap], order[index]];
    }
    Object.assign(round, { order, phase:'shuffling', startedAt:this.now(), anchor:0 });
    this.advance(round, 'choose', shuffleMs);
    return this.publish();
  }

  advance(round, phase, duration) {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.round !== round) return;
      round.phase = phase;
      this.publish();
    }, duration);
    this.timer.unref?.();
  }

  choose(number, index) {
    const round = this.roundFor(number, 'choose');
    const { perPage } = this.layout();
    const first = Math.floor(round.anchor / perPage) * perPage;
    if (!Number.isInteger(index) || index < first || index >= Math.min(first + perPage, round.options.length)) throw Error('表示中の伏せ札を選んでください');
    round.phase = 'picked';
    round.picked = round.anchor = index;
    this.advance(round, 'complete', revealMs);
    return this.publish();
  }

  page(number, direction) {
    const round = this.roundFor(number);
    if (!['preview','choose','complete'].includes(round.phase) || ![-1, 1].includes(direction)) throw Error('この状態ではページを変更できません');
    const { perPage } = this.layout();
    const next = (Math.floor(round.anchor / perPage) + direction) * perPage;
    if (next < 0 || next >= round.options.length) return this.snapshot();
    round.anchor = next;
    return this.publish();
  }

  dismiss(number) {
    const round = this.roundFor(number);
    if (!['preview','complete'].includes(round.phase)) throw Error('現在の抽選が終わるまでお待ちください');
    this.round = null;
    return this.publish();
  }

  restoreDisplayPreference(value) {
    this.show = this.displayPreference = value;
  }

  showOnDisplay(value, savePreference = () => {}) {
    if (!this.enabled) throw Error('抽選は停止中です');
    if (typeof value !== 'boolean') throw Error('表示の指定が不正です');
    if (savePreference && this.displayPreference !== value) {
      savePreference(value);
      this.displayPreference = value;
    }
    if (this.show === value) return this.snapshot();
    this.show = value;
    return this.publish();
  }

  resize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    const before = this.layout();
    this.viewport = { width: Math.min(370, Math.max(120, width)), height:Math.min(345, Math.max(80, height)) };
    const after = this.layout();
    if (this.show && this.round && (before.columns !== after.columns || before.perPage !== after.perPage)) this.publish();
  }
}

module.exports = { DrumDraw, drawLayout };

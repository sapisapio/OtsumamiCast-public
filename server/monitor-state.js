// PCで受け取った情報だけを、表示先に依存せず保持する。
const { EventEmitter } = require('events');
const { StampMonitorState } = require('./stamp-monitor-state');

const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
function cleanReply(value) {
  if (!value || !Number.isInteger(value.number) || value.number < 1) return null;
  return { number: value.number, name: text(value.name, 200), mail: text(value.mail, 200), date: text(value.date, 100),
    id: text(value.id, 100), body: text(value.body, 8000), deleted: value.deleted === true,
    sourceNumber: Number.isInteger(value.sourceNumber) ? value.sourceNumber : value.number,
    sourceTitle: text(value.sourceTitle, 300), sourceUrl: text(value.sourceUrl, 2048) };
}

class MonitorState extends EventEmitter {
  constructor() {
    super();
    this.stamps = new StampMonitorState();
    this.info = null;
    this.replies = new Map();
    this.currentNumber = 0;
    this.revision = 0;
    this.replyRevision = 0;
  }
  changed(replies = false) {
    this.revision++;
    if (replies) this.replyRevision++;
    this.emit('change');
  }
  recordStamp(payload) {
    const item = this.stamps.record(payload);
    if (item) this.changed();
    return item;
  }
  setReplies(info, incoming, reset = false) {
    const url = text(info?.url, 2048);
    if (reset || url !== this.info?.url) { this.replies.clear(); this.currentNumber = 0; }
    this.info = url ? { url, title: text(info.title, 300), feed: info.feed === true } : null;
    if (!this.info) this.replies.clear();
    else for (const value of incoming || []) {
      const reply = cleanReply(value);
      if (reply) this.replies.set(reply.number, reply);
    }
    const numbers = [...this.replies.keys()].sort((a, b) => a - b);
    for (const number of numbers.slice(0, Math.max(0, numbers.length - 200))) this.replies.delete(number);
    this.changed(true);
  }
  setCurrent(value) {
    if (value?.url !== this.info?.url || !Number.isInteger(value.number) || value.number < 0 || value.number === this.currentNumber) return;
    this.currentNumber = value.number;
    this.changed(true);
  }
  snapshot() {
    return { revision: this.revision, stamps: this.stamps.snapshot(),
      replies: { revision: this.replyRevision, info: this.info && { ...this.info }, currentNumber: this.currentNumber,
        responses: [...this.replies.values()].sort((a, b) => a.number - b.number).map((res) => ({ ...res })) } };
  }
}

module.exports = { MonitorState, monitorState: new MonitorState() };

const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');

const CANCEL_DELAY_MS = 5000;

function cleanText(input, limit) {
  if (typeof input !== 'string' || input.length > limit * 2) return '';
  const text = input.trim();
  return [...text].length <= limit && !/[\x00-\x1f\x7f]/.test(text) ? text : '';
}

class Matching extends EventEmitter {
  constructor(manager, { now = () => performance.now() } = {}) {
    super();
    this.manager = manager;
    this.now = now;
    this.current = null;
    this.enabled = true;
    this.hosting = manager.hasHost();
    this.entries = new Map();
    this.requests = new WeakMap();
    this.actions = new WeakMap();
    this.revision = 0;
  }

  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.publish();
  }

  refreshHosting() {
    const hosting = this.manager.hasHost();
    if (hosting === this.hosting) return;
    this.hosting = hosting;
    this.publish();
  }

  snapshot(ws = null) {
    const current = this.current;
    if (!this.enabled || (ws && !this.hosting) || !current) return { revision: this.revision, current: null };
    const count = this.entries.size;
    const entry = ws && this.entries.get(ws);
    // 同じ回線の別の接続から参加済みなら、この接続からは参加できないことを伝える。
    const taken = !!ws && !entry && this.addressTaken(this.addressOf(ws));
    return { revision: this.revision, current: { id: current.id, title: current.title,
      limit: current.limit, closed: current.closed, count, full: count >= current.limit,
      ...(ws ? { mine: !!entry, taken, cancelWaitMs: entry ? Math.max(0, Math.ceil(entry.cancelAt - this.now())) : 0 } : {}) } };
  }

  addressOf(ws) {
    return this.manager.getClientIp?.(ws) || '';
  }

  addressTaken(address) {
    if (!address) return false;
    for (const entry of this.entries.values()) if (entry.address === address) return true;
    return false;
  }

  hostSnapshot() {
    return { ...this.snapshot(), show: this.current?.show === true, names: [...this.entries.values()].map(entry => entry.name) };
  }

  streamSnapshot() {
    return this.hosting && this.current?.show ? this.snapshot() : { revision: this.revision, current: null };
  }

  start({ title, limit, show } = {}) {
    if (!this.enabled) throw Error('募集は停止中です');
    title = cleanText(title, 80);
    if (!title) throw Error('募集名は1〜80文字で入力してください');
    if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw Error('募集人数は1〜30人です');
    if (this.current && !this.current.closed) throw Error('現在の募集を締め切ってください');
    this.current = { id: randomUUID(), title, limit, show: show === true, closed: false };
    this.entries.clear();
    this.publish();
    return this.hostSnapshot();
  }

  action(action, input) {
    if (!this.enabled) throw Error('募集は停止中です');
    if (action === 'start') return this.start(input ?? {});
    if (!this.current) return this.hostSnapshot();
    if (action === 'show' && typeof input === 'boolean') this.current.show = input;
    else if (action === 'close') this.current.closed = true;
    else if (action === 'clear' && this.current.closed) {
      this.current = null;
      this.entries.clear();
    } else throw Error('募集の操作が不正です');
    this.publish();
    return this.hostSnapshot();
  }

  send(ws) {
    if (this.manager.clients.get(ws)?.role !== 'viewer' || ws.readyState !== 1 || ws.bufferedAmount > 65536) return;
    this.manager.sendTo(ws, { type: 'matching', state: this.snapshot(ws) });
  }

  publish() {
    this.revision++;
    for (const ws of this.manager.clients.keys()) this.send(ws);
    this.emit('changed', { host: this.hostSnapshot(), stream: this.streamSnapshot() });
  }

  handle(ws, { action, id, name }) {
    if (this.manager.clients.get(ws)?.role !== 'viewer') return;
    const now = this.now();
    const entry = this.entries.get(ws);
    if (action === 'leave' && entry && now < entry.cancelAt) return;
    const limit = action === 'state' ? this.requests : this.actions;
    if (now - (limit.get(ws) ?? -Infinity) < 500) return;
    limit.set(ws, now);
    const current = this.current;
    if (!this.enabled || !this.hosting || action === 'state' || !current || current.closed || id !== current.id) return this.send(ws);
    if (action === 'leave') return this.disconnect(ws);
    if (action !== 'join' || this.entries.has(ws) || this.entries.size >= current.limit) return this.send(ws);
    const label = cleanText(name, 40);
    if (!label) return this.send(ws);
    // 1回線（同じIP）につき1枠。タブを増やして枠を埋められないようにする。
    const address = this.addressOf(ws);
    if (!address || this.addressTaken(address)) return this.send(ws);
    this.entries.set(ws, { name: label, address, cancelAt: now + CANCEL_DELAY_MS });
    this.publish();
  }

  disconnect(ws) {
    if (this.current?.closed) return;
    if (this.entries.delete(ws)) this.publish();
  }
}

module.exports = { Matching };

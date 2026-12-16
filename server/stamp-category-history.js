// カテゴリの操作の履歴（直近100件）。配信者が「元に戻す」「この時点まで戻す」に使う。
// stamp-config.json と同じフォルダの stamp-category-history.json に保存する。
// 誰がしたかは「配信者」か「リスナー」と、リスナーの見分け用の短い印だけを残す（IPそのものは残さない）。
const crypto = require('crypto');
const { atomicWriteJson, readJsonSafe, afterPrevious } = require('./json-store');

const MAX_ENTRIES = 100;
// change：スタンプへの付け外し（changes: [{ op:'add'|'remove', category, urls }]。移動は外す＋付ける）
// create / delete / rename：カテゴリそのものの操作
const TYPES = new Set(['change', 'create', 'delete', 'rename']);

class StampCategoryHistory {
  constructor(filePath) {
    this.filePath = filePath;
    this.entries = [];
    this._writeQueue = Promise.resolve();
    this._salt = crypto.randomBytes(8).toString('hex');
  }

  async load() {
    const result = await readJsonSafe(this.filePath, (data) => data && Array.isArray(data.entries));
    const entries = result && result.data && Array.isArray(result.data.entries) ? result.data.entries : [];
    this.entries = entries.filter((entry) => entry && TYPES.has(entry.type) && typeof entry.id === 'string').slice(-MAX_ENTRIES);
  }

  // リスナーの見分け用の印（起動ごとに変わる。同じ起動の中で「同じ人か」だけわかる）
  whoMark(ip) {
    if (!ip) return '';
    return crypto.createHash('sha256').update(this._salt + ip).digest('hex').slice(0, 4);
  }

  /**
   * @param {object} entry { type, by:'host'|'viewer', who, changes, category, label, from, to, index, urls }
   * @returns {object} 記録した項目
   */
  async record(entry) {
    if (!entry || !TYPES.has(entry.type)) return null;
    // 何も変わらなかった付け外しは残さない
    if (entry.type === 'change') {
      entry.changes = (Array.isArray(entry.changes) ? entry.changes : []).filter((c) => Array.isArray(c.urls) && c.urls.length);
      if (!entry.changes.length) return null;
    }
    const item = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), undone: false, ...entry };
    this.entries.push(item);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    await this.save();
    return item;
  }

  list() {
    return this.entries.slice().reverse();
  }

  find(id) {
    return this.entries.find((entry) => entry.id === id) || null;
  }

  async markUndone(ids) {
    const set = new Set(ids);
    let changed = false;
    this.entries.forEach((entry) => { if (set.has(entry.id) && !entry.undone) { entry.undone = true; changed = true; } });
    if (changed) await this.save();
  }

  save() {
    const snapshot = { version: 1, entries: this.entries.slice() };
    this._writeQueue = afterPrevious(this._writeQueue).then(() => atomicWriteJson(this.filePath, snapshot));
    return this._writeQueue;
  }
}

module.exports = StampCategoryHistory;
module.exports.MAX_ENTRIES = MAX_ENTRIES;

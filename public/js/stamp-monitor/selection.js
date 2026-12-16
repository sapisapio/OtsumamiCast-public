// 表示の固定は端末ごとに持つ。固定したスタンプは履歴の上限を超えても見続けられる。
export class StampSelection {
  constructor() {
    this.entries = [];
    this.selected = null;
    this.following = true;
    this.seenId = 0;
  }

  update(entries) {
    this.entries = entries;
    if (this.following) this.latest();
  }

  select(item = this.selected) {
    if (!item) return;
    this.selected = item;
    this.following = false;
    this.seenId = this.entries[0]?.id || 0;
  }

  latest() {
    this.following = true;
    this.selected = this.entries[0] || null;
    this.seenId = this.entries[0]?.id || 0;
  }

  get pending() { return this.following ? 0 : Math.max(0, (this.entries[0]?.id || 0) - this.seenId); }
}

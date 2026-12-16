// Fast と HTTP の両方で受け取るレスを、番号ごとに一度だけ保持する。
export class ResponseStore {
  constructor() { this.byNumber = new Map(); }

  add(incoming) {
    const added = [];
    for (const res of incoming) {
      if (this.byNumber.has(res.number)) continue;
      this.byNumber.set(res.number, res);
      added.push(res);
    }
    return added;
  }

  clear() { this.byNumber.clear(); }
  remove(number) { this.byNumber.delete(number); }

  /** 板全体では、読み終えた古いレスだけを減らす（未読は残す）。 */
  removable(currentNumber, limit = 3000, keep = 2000) {
    if (this.byNumber.size <= limit) return [];
    const numbers = [...this.byNumber.keys()];
    return numbers.slice(0, numbers.length - keep).filter((n) => n < currentNumber);
  }
}

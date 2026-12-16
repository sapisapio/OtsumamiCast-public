// 確認用の受信履歴。設定やスタンプの元ファイルは変更せず、起動中だけ保持する。
function stampPath(value) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/stamps/')) return null;
  let name;
  try { name = decodeURIComponent(value.split(/[?#]/)[0].slice('/stamps/'.length)); }
  catch { return null; }
  if (!name || /[/\\\u0000-\u001f]/.test(name) || !/\.(png|apng|jpe?g|gif|webp|mp4|webm)$/i.test(name)) return null;
  return { name, url: `/stamps/${encodeURIComponent(name)}` };
}

const DRAWING_ID = /^\d{13}-[a-f0-9]{64}$/;

class StampMonitorState {
  constructor({ limit = 40, now = Date.now } = {}) {
    this.limit = limit;
    this.now = now;
    this.nextId = 0;
    this.entries = [];
  }

  record(payload) {
    let item;
    if (typeof payload?.drawing === 'string' && DRAWING_ID.test(payload.drawing)) {
      // リスナーが描いて送ったお絵かきスタンプ（PC本体のお絵かき履歴にある画像）。
      const url = `/drawing-stamps/${payload.drawing}.png`;
      item = { name: 'お絵かきスタンプ.png', url, thumbnail: url, drawing: true, video: false };
    } else {
      const stamp = stampPath(payload?.filename);
      if (!stamp) return null;
      item = { ...stamp, video: /\.(mp4|webm)$/i.test(stamp.name),
        thumbnail: `/stamps/thumbs/${encodeURIComponent(stamp.name.replace(/\.[^.]+$/, ''))}.png` };
    }
    Object.assign(item, { id: ++this.nextId, receivedAt: this.now() });
    this.entries.unshift(item);
    this.entries.length = Math.min(this.entries.length, this.limit);
    return { ...item };
  }

  snapshot() { return { entries: this.entries.map((item) => ({ ...item })) }; }
}

module.exports = { StampMonitorState, stampPath };

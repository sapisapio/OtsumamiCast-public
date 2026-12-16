const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const sharp = require('sharp');
const { colors, transparent } = require('../public/js/drawing-pixels');
const { atomicWriteBuffer } = require('./json-store');

const INTERVAL = 10 * 60 * 1000;
const LIMIT = 20;
// 届いたお絵かきスタンプは画像（png）。以前の版で残した線の記録（json）も読める。
const TYPES = new Map([['shared', ['png']], ['stamps', ['png', 'json']]]);
const ID = /^(\d{13})-([a-f0-9]{64})$/;
const palette = Buffer.from(colors.flatMap(color => [...Buffer.from(color.slice(1), 'hex')]));

class DrawingHistory extends EventEmitter {
  constructor(room, directory, { now = Date.now, interval = INTERVAL, limit = LIMIT } = {}) {
    super();
    this.room = room;
    this.directory = directory;
    this.saveDirectory = path.join(path.dirname(directory), 'drawings');
    this.now = now;
    this.limit = limit;
    this.pending = Promise.resolve();
    this.captureBeforeReset = () => this.background(this.capture());
    this.recordStamp = ({ png }) => {
      if (typeof png !== 'string') return;
      const content = Buffer.from(png, 'base64');
      // 保存できたら、届いたスタンプの確認画面へ知らせる（同じ絵ならすでにある方を指す）。
      this.background(this.enqueue('stamps', content, file => atomicWriteBuffer(file, content))
        .then(result => this.emit('stamp-saved', result.id)));
    };
    room.on('before-reset', this.captureBeforeReset);
    room.on('stamp', this.recordStamp);
    this.timer = setInterval(() => {
      if (room.enabled()) this.background(this.capture());
    }, interval);
    this.timer.unref();
  }

  background(task) {
    task.catch(error => {
      console.error('お絵かきの仮保存に失敗しました:', error);
      this.emit('archive-error');
    });
  }

  async entries(type) {
    const exts = TYPES.get(type);
    if (!exts) throw Error('お絵かき履歴の種類が不正です');
    let files;
    try {
      files = await fs.readdir(path.join(this.directory, type), { withFileTypes:true });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const ids = new Set();
    for (const file of files) {
      if (!file.isFile()) continue;
      const ext = exts.find(each => file.name.endsWith('.' + each));
      const id = ext && file.name.slice(0, -ext.length - 1);
      if (id && ID.test(id)) ids.add(id);
    }
    return [...ids].sort().reverse();
  }

  // 新しく書くのは1つ目の形式。読む時は、ある方の形式を使う。
  filename(type, id, ext = TYPES.get(type)?.[0]) {
    if (!TYPES.has(type) || !TYPES.get(type).includes(ext) || typeof id !== 'string' || !ID.test(id)) throw Error('お絵かき履歴の項目が不正です');
    return path.join(this.directory, type, id + '.' + ext);
  }

  // 届いたお絵かきスタンプの画像の場所（確認画面で表示する）。
  stampFile(id) {
    return this.filename('stamps', id, 'png');
  }

  async existing(type, id) {
    this.filename(type, id);
    for (const ext of TYPES.get(type)) {
      const file = this.filename(type, id, ext);
      try { await fs.lstat(file); return { file, ext }; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    throw Object.assign(Error('このお絵かき履歴は見つかりません'), { code:'ENOENT' });
  }

  enqueue(type, contents, write) {
    const hash = createHash('sha256').update(contents).digest('hex');
    const id = this.now() + '-' + hash;
    const task = this.pending.then(async () => {
      const existing = await this.entries(type);
      const duplicate = existing.find(entry => entry.endsWith('-' + hash));
      if (duplicate) return { status:'duplicate', id:duplicate };
      await write(this.filename(type, id));
      await Promise.all([...existing, id].sort().reverse().slice(this.limit)
        .flatMap(old => TYPES.get(type).map(ext => fs.rm(this.filename(type, old, ext), { force:true }))));
      this.emit('changed');
      return { status:'saved', id };
    });
    this.pending = task.catch(() => {});
    return task;
  }

  capture() {
    if (!this.room.version) return Promise.resolve({ status:'blank' });
    const { pixels, width, height } = this.room.board.raster;
    if (!pixels.some(color => color !== transparent)) return Promise.resolve({ status:'blank' });
    // 描画の消去や次の描画より前に、この時点の絵を確保する。
    const copy = Buffer.from(pixels);
    return this.enqueue('shared', copy, async (file) => {
      // 透明の画素は透明のまま書き出す。
      const rgba = Buffer.alloc(copy.length * 4);
      for (let i = 0; i < copy.length; i++) {
        if (copy[i] === transparent) continue;
        const color = copy[i] * 3;
        rgba[i * 4] = palette[color];
        rgba[i * 4 + 1] = palette[color + 1];
        rgba[i * 4 + 2] = palette[color + 2];
        rgba[i * 4 + 3] = 255;
      }
      const png = await sharp(rgba, { raw:{ width, height, channels:4 } }).png().toBuffer();
      await atomicWriteBuffer(file, png);
    });
  }

  async list(type) {
    return (await this.entries(type)).slice(0, this.limit).map(id => ({
      id, time:Number(id.slice(0, 13))
    }));
  }

  async read(type, id) {
    const { file, ext } = await this.existing(type, id);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw Error('このお絵かき履歴は読み込めません');
    return { content:await fs.readFile(file), ext };
  }

  async preview(type, id) {
    const { content, ext } = await this.read(type, id);
    return ext === 'png' ? { png:content.toString('base64') } : { strokes:JSON.parse(content) };
  }

  async save(id) {
    const { content } = await this.read('shared', id);
    const time = new Date(Number(id.slice(0, 13))).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(this.saveDirectory, '全体お絵かき-' + time + '-' + id.slice(14, 24) + '.png');
    await atomicWriteBuffer(file, content);
    return file;
  }

  async close() {
    clearInterval(this.timer);
    this.room.off('before-reset', this.captureBeforeReset);
    this.room.off('stamp', this.recordStamp);
    await this.pending;
  }
}

module.exports = { DrawingHistory, INTERVAL };

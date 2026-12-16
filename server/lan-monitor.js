// 必要な間だけLANの指定アドレスで開く、表示専用のサーバー。
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { monitorState } = require('./monitor-state');

const ASSETS = new Map([
  ['lan-monitor.css', 'css/lan-monitor.css'], ['stamp-monitor.css', 'css/stamp-monitor.css'],
  ['lan-monitor/page.js', 'js/lan-monitor/page.js'], ['lan-monitor/replies.js', 'js/lan-monitor/replies.js'],
  ['stamp-monitor/view.js', 'js/stamp-monitor/view.js'], ['stamp-monitor/selection.js', 'js/stamp-monitor/selection.js'],
  ['res-viewer/res-format.js', 'js/res-viewer/res-format.js']
]);
function ipv4(address) {
  const parts = String(address || '').replace(/^::ffff:/, '').split('.');
  if (parts.length !== 4 || parts.some((n) => !/^\d{1,3}$/.test(n) || +n > 255)) return null;
  return parts.reduce((n, octet) => ((n << 8) | +octet) >>> 0, 0);
}
function sameSubnet(address, network) {
  const a = ipv4(address), b = ipv4(network?.address), mask = ipv4(network?.netmask);
  return a !== null && b !== null && mask !== null && mask !== 0 && ((a & mask) >>> 0) === ((b & mask) >>> 0);
}
function listInterfaces() {
  const found = [];
  for (const [name, interfaces] of Object.entries(os.networkInterfaces())) for (const nic of interfaces || []) {
    if (nic.internal || !['IPv4', 4].includes(nic.family)) continue;
    const [a, b] = nic.address.split('.').map(Number);
    if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) continue;
    found.push({ name, address: nic.address, netmask: nic.netmask });
  }
  const virtual = (name) => /virtual|vethernet|vmware|docker|wsl|tailscale|zerotier/i.test(name) ? 1 : 0;
  return found.sort((a, b) => virtual(a.name) - virtual(b.name) || a.name.localeCompare(b.name));
}

class LanMonitor {
  constructor({ state = monitorState, interfaces = listInterfaces, stampDir, publicDir = path.join(__dirname, '..', 'public') } = {}) {
    this.state = state; this.interfaces = interfaces; this.stampDir = stampDir; this.publicDir = publicDir;
    this.server = null; this.clients = new Set(); this.sockets = new Set(); this.queue = Promise.resolve();
    this.onChange = () => {
      if (this.timer) return;
      this.timer = setTimeout(() => { this.timer = null; this.broadcast(); }, 100);
    };
  }
  enqueue(task) { const run = this.queue.then(task); this.queue = run.catch(() => {}); return run; }
  info() {
    return { enabled: !!this.server?.listening, interfaces: this.interfaces(), address: this.network?.address || '',
      url: this.url || '', qr: this.qr || '' };
  }
  start(address) { return this.enqueue(async () => {
    const network = this.interfaces().find((nic) => nic.address === address);
    if (!network) throw new Error('使用するLAN接続を選び直してください');
    if (this.server?.listening && this.network.address === address) return this.info();
    await this.closeServer();
    this.network = network; this.token = crypto.randomBytes(24).toString('hex');
    const app = express(); this.server = http.createServer(app);
    this.server.maxConnections = 24; this.server.headersTimeout = 10000; this.server.requestTimeout = 10000;
    this.server.on('connection', (socket) => { this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket)); });
    this.routes(app);
    try {
      await new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(0, network.address, () => { this.server.removeListener('error', reject); resolve(); });
      });
      this.origin = `http://${network.address}:${this.server.address().port}`;
      this.cookieName = `ots_monitor_${this.server.address().port}`;
      this.url = `${this.origin}/monitor/#key=${this.token}`;
      this.qr = await require('qrcode').toDataURL(this.url, { width: 288, margin: 4, errorCorrectionLevel: 'M' });
      this.state.on('change', this.onChange);
      return this.info();
    } catch (error) { await this.closeServer(); throw error; }
  }); }
  authorized(value) {
    if (typeof value !== 'string' || !this.token || !/^[a-f0-9]{48}$/.test(value)) return false;
    return crypto.timingSafeEqual(Buffer.from(value), Buffer.from(this.token));
  }
  hasCookie(req) {
    const cookie = String(req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(this.cookieName + '='));
    return this.authorized(cookie?.slice(this.cookieName.length + 1));
  }
  routes(app) {
    app.disable('x-powered-by');
    app.use((req, res, next) => {
      res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY');
      if (!sameSubnet(req.socket.remoteAddress, this.network) || req.headers.host !== this.origin?.slice('http://'.length)) return res.sendStatus(404);
      if (req.headers.origin && req.headers.origin !== this.origin) return res.sendStatus(403);
      next();
    });
    app.get(/^\/monitor$/, (_req, res) => res.redirect('/monitor/'));
    app.get('/monitor/', (_req, res) => {
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
      res.sendFile(path.join(this.publicDir, 'monitor.html'));
    });
    for (const [url, file] of ASSETS) app.get('/monitor/assets/' + url, (_req, res) => res.sendFile(path.join(this.publicDir, file)));
    app.post('/monitor/session', (req, res) => {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!this.authorized(token)) return res.sendStatus(401);
      res.setHeader('Set-Cookie', `${this.cookieName}=${this.token}; HttpOnly; SameSite=Strict; Path=/monitor/`);
      res.sendStatus(204);
    });
    app.use('/monitor', (req, res, next) => {
      if (req.method !== 'GET' || !this.hasCookie(req)) return res.sendStatus(401);
      next();
    });
    app.get('/monitor/events', (req, res) => {
      if (this.clients.size >= 8) return res.sendStatus(503);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Connection', 'keep-alive'); res.flushHeaders();
      this.clients.add(res); this.send(res, this.state.snapshot());
      const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, 15000);
      req.once('close', () => { clearInterval(heartbeat); this.clients.delete(res); });
    });
    app.use('/monitor/stamps', (req, res, next) => {
      let parts;
      try { parts = decodeURIComponent(req.path).split('/').filter(Boolean); } catch { return res.sendStatus(404); }
      if (!((parts.length === 1 || (parts.length === 2 && parts[0] === 'thumbs'))
        && parts.every((part) => part !== '.' && part !== '..' && !/[\\\u0000-\u001f]/.test(part))
        && /\.(png|apng|jpe?g|gif|webp|mp4|webm)$/i.test(parts.at(-1)))) return res.sendStatus(404);
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'"); next();
    }, express.static(this.stampDir || require('../config/default').SERVER.STAMP_DIR, { index: false, redirect: false,
      setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }));
    // 届いたお絵かきスタンプ（PC本体が渡す読み出し口を使う）。
    app.get(/^\/monitor\/drawing-stamps\/(\d{13}-[a-f0-9]{64})\.png$/, (req, res) => {
      if (!this.sendDrawingStamp) return res.sendStatus(404);
      this.sendDrawingStamp(req, res);
    });
    app.use((_req, res) => res.sendStatus(404));
    app.use((error, _req, res, _next) => { if (!res.headersSent) res.sendStatus(error.status === 404 ? 404 : 500); });
  }
  send(res, snapshot) {
    if (res.destroyed || res.writableLength > 1024 * 1024) { res.destroy(); return; }
    res.write('data: ' + JSON.stringify(snapshot) + '\n\n');
  }
  broadcast() { const snapshot = this.state.snapshot(); for (const res of this.clients) this.send(res, snapshot); }
  async closeServer() {
    this.state.removeListener('change', this.onChange); clearTimeout(this.timer); this.timer = null;
    this.token = null; this.url = ''; this.qr = ''; this.network = null;
    const server = this.server; this.server = null;
    for (const res of this.clients) res.end(); this.clients.clear();
    for (const socket of this.sockets) socket.destroy(); this.sockets.clear();
    if (server) await new Promise((resolve) => { server.close(() => resolve()); });
  }
  stop() { return this.enqueue(() => this.closeServer()); }
}

module.exports = { LanMonitor, lanMonitor: new LanMonitor(), sameSubnet, listInterfaces };

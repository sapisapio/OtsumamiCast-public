import { createStampMonitor } from '../stamp-monitor/view.js';
import { createRepliesView } from './replies.js';

const connection = document.getElementById('phoneConnection');
const stamps = createStampMonitor(document.getElementById('phoneStamps'), { resolveUrl: (url) => '/monitor' + url });
const replies = createRepliesView(document.getElementById('phoneReplies'), document.getElementById('phoneLatest'), document.getElementById('phoneThread'));
const key = new URLSearchParams(location.hash.slice(1)).get('key');
let source = null, timer = null, attempt = 0, lastStamp = -1, connecting = false, denied = false;
const status = (message, ok = false) => { connection.textContent = message; connection.classList.toggle('connected', ok); };
function disconnect() { attempt++; connecting = false; clearTimeout(timer); source?.close(); source = null; }
function retry() {
  disconnect();
  status('切断しました。接続し直しています…');
  if (!document.hidden) timer = setTimeout(connect, 3000);
}
async function connect() {
  if (connecting || denied || document.hidden || source?.readyState === EventSource.OPEN) return;
  if (!key) { status('PCに表示したQRコードを読み取ってください'); return; }
  connecting = true;
  const current = ++attempt;
  status('PCへ接続中…');
  try {
    const response = await fetch('session', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, credentials: 'same-origin' });
    if (current !== attempt) return;
    if (response.status === 401 || response.status === 403) {
      denied = true; status('接続先が変わりました。PCのQRコードを読み直してください'); return;
    }
    if (!response.ok) throw new Error('接続できません');
    const stream = new EventSource('events'); source = stream;
    stream.onopen = () => { if (source === stream) status('PCに接続中', true); };
    stream.onmessage = (event) => {
      if (source !== stream) return;
      try {
        const data = JSON.parse(event.data);
        const stampId = data.stamps.entries[0]?.id || 0;
        if (stampId !== lastStamp) { stamps.update(data.stamps); lastStamp = stampId; }
        replies.update(data.replies);
        status('PCに接続中', true);
      } catch { status('表示データを受け取れませんでした'); }
    };
    stream.onerror = () => { if (source === stream) retry(); };
  } catch { if (current === attempt) retry(); }
  finally { if (current === attempt) connecting = false; }
}

const readPref = (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } };
const savePref = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
let font = Math.max(16, Math.min(36, Number(readPref('monitor-font', '22')) || 22));
function applyFont() { document.documentElement.style.setProperty('--reply-font', `${font}px`); replies.resize(); }
document.getElementById('phoneSmaller').addEventListener('click', () => { font = Math.max(16, font - 2); savePref('monitor-font', font); applyFont(); });
document.getElementById('phoneLarger').addEventListener('click', () => { font = Math.min(36, font + 2); savePref('monitor-font', font); applyFont(); });
const mode = document.getElementById('phoneMode');
mode.value = ['both', 'replies', 'stamps'].includes(readPref('monitor-mode', 'both')) ? readPref('monitor-mode', 'both') : 'both';
function applyMode() { document.body.dataset.mode = mode.value; savePref('monitor-mode', mode.value); replies.resize(); }
mode.addEventListener('change', applyMode);
const full = document.getElementById('phoneFullscreen');
full.hidden = !document.documentElement.requestFullscreen;
full.addEventListener('click', () => { document.documentElement.requestFullscreen().catch(() => {}); });
window.addEventListener('resize', () => replies.resize());
document.addEventListener('visibilitychange', () => { if (document.hidden) disconnect(); else connect(); });
window.addEventListener('online', connect);
window.addEventListener('pagehide', disconnect);
window.addEventListener('pageshow', connect);
applyFont(); applyMode(); connect();

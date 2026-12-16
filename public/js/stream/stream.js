// 配信向けの窓の中身。?kind= で、テロップ・配信コメント・自由テロップ・時計・タイマーを描き分ける

import { read, formatMs } from './gadget-timer.js';

const kind = new URLSearchParams(location.search).get('kind') || 'telop';
const root = document.getElementById('root');
document.body.className = `kind-${kind}`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setVars(node, vars) {
  for (const [name, value] of Object.entries(vars)) node.style.setProperty(name, value);
}

/** 同じ人（ID、なければ名前）はいつも同じ色 */
function personHue(key) {
  let hash = 2166136261;
  for (const c of String(key || '')) hash = Math.imul(hash ^ c.codePointAt(0), 16777619) >>> 0;
  return hash % 360;
}

// ---------- テロップ ----------

function renderTelop(data) {
  const style = data.style || {};
  const box = el('div', `telop bg-${style.background || 'none'}`);
  setVars(box, {
    '--font-size': `${style.fontSize || 40}px`,
    '--text': style.textColor || '#ffffff',
    '--outline': style.outlineColor || '#000000',
    '--outline-width': `${style.outlineWidth ?? 3}px`,
    '--bg-alpha': String(1 - (style.bgTransparency || 0) / 100),
    '--title-back': style.titleBack || '#1f2937',
    '--title-text': style.titleText || '#eef2f7',
    '--title-border': style.titleBorderOn === false ? 'transparent' : (style.titleBorder || '#ffffff')
  });
  // 装飾の色を指定しなければ、装飾ごとの既定の色（--effect-default）になる
  if (style.effectColor) box.style.setProperty('--effect', style.effectColor);
  box.appendChild(el('div', 'telop-bg'));
  if (style.titleBand !== false && data.title) {
    box.classList.add('has-title');
    box.appendChild(el('div', 'telop-title', data.title));
  }
  const text = el('div', `telop-text effect-${style.effect || 'standard'}${data.aa ? ' aa' : ''}`);
  const value = String(data.text || '');
  const shown = data.shown === undefined || data.shown < 0 ? value.length : Math.min(value.length, data.shown);
  // まだ読んでいない部分も場所だけ取っておき、行の折り返しがずれないようにする
  text.append(el('span', 'telop-shown', value.slice(0, shown)), el('span', 'telop-rest', value.slice(shown)));
  text.dataset.text = value.slice(0, shown);
  box.appendChild(text);
  root.replaceChildren(box);
  // 窓に入りきらないときは文字を小さくする（アスキーアートは崩さないよう、もっと小さくてよい）
  const size = style.fontSize || 40;
  fitText(text, size, data.aa ? 8 : Math.max(12, Math.round(size / 2)));
}

/**
 * 枠に収まるまで文字を小さくする（min まで）。収まる中でいちばん大きい大きさを二分探索で探す
 * @param {HTMLElement} node 大きさを変え、はみ出しを測る要素
 */
function fitText(node, size, min) {
  const overflows = () => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1;
  node.style.fontSize = `${size}px`;
  if (!overflows()) return;
  let low = min;
  let high = size;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    node.style.fontSize = `${mid}px`;
    if (overflows()) high = mid;
    else low = mid;
  }
  node.style.fontSize = `${low}px`;
}

// ---------- 配信コメント ----------

const SKINS = ['outline', 'bubble', 'card', 'neon', 'vertical', 'chat', 'talk', 'pop', 'washi', 'terminal', 'rpg', 'rpgblue', 'glass'];
let shownKeys = new Set();

function renderComments(data) {
  const style = data.style || {};
  const skin = SKINS.includes(style.skin) ? style.skin : 'outline';
  const list = el('div', `comments skin-${skin}`);
  setVars(list, {
    '--font-size': `${style.fontSize || 24}px`,
    '--bg-alpha': String(1 - (style.bgTransparency || 0) / 100)
  });
  // 文字の色を指定しなければ、スキンごとの色のまま
  if (style.textColor) {
    list.classList.add('custom-text');
    list.style.setProperty('--comment-text', style.textColor);
  }
  const next = new Set();
  for (const item of data.items || []) {
    const hue = personHue(item.id || item.name);
    const node = el('div', 'comment');
    // パネル（背景・枠・影）は別の層に描き、その層だけを透かす
    node.appendChild(el('div', 'comment-bg'));
    node.style.setProperty('--person', `hsl(${hue} 72% 55%)`);
    node.style.setProperty('--person-dark', `hsl(${hue} 72% 38%)`);
    // トークは人ごとに左右を決める
    if (skin === 'talk' && hue % 2) node.classList.add('right');
    if (style.slide !== false && !shownKeys.has(item.key)) node.classList.add('enter');
    next.add(item.key);
    const meta = [];
    if (style.showNumber) meta.push(`${item.number}`);
    if (style.showName !== false && item.name) meta.push(item.name);
    if (style.showTime !== false && item.time) meta.push(item.time);
    const header = skin === 'rpg' ? (item.name || '名無し') : meta.join('  ');
    if (header) node.appendChild(el('div', 'comment-meta', `${skin === 'terminal' ? '> ' : ''}${header}`));
    node.appendChild(el('div', 'comment-body', skin === 'rpg' ? `＊「${item.body}」` : item.body));
    list.appendChild(node);
  }
  shownKeys = next;
  root.replaceChildren(list);
  // 窓に入りきらない古いコメントは消す
  const limit = skin === 'vertical' ? list.clientWidth : list.clientHeight;
  while (list.children.length > 1 && (skin === 'vertical' ? list.scrollWidth : list.scrollHeight) > limit + 1) {
    list.firstElementChild.remove();
  }
}

// ---------- 自由テロップ ----------

function renderFreeTelop(data) {
  const style = data.style || {};
  const box = el('div', 'free-telop');
  // 文字の部分だけをクリックの対象にするため、窓いっぱいの箱とは分ける
  if (data.text) box.appendChild(el('span', 'free-telop-text', data.text));
  setVars(box, {
    '--font-size': `${style.fontSize || 48}px`,
    '--text': style.textColor || '#ffffff',
    '--outline': style.outlineColor || '#000000',
    '--outline-width': `${style.outlineWidth ?? 4}px`
  });
  if (style.font === 'system') box.classList.add('system-font');
  root.replaceChildren(box);
  const size = style.fontSize || 48;
  fitText(box, size, Math.max(12, Math.round(size / 2)));
}

// ---------- 時計とタイマー ----------

let gadgetData = {};

function renderGadget() {
  const theme = gadgetData.theme === 'light' ? 'light' : 'dark';
  const box = el('div', `gadget theme-${theme}`);
  const now = Date.now();
  if (kind === 'clock') {
    const date = new Date(now);
    const two = (n) => String(n).padStart(2, '0');
    box.append(
      el('div', 'gadget-label', date.toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' })),
      el('div', 'gadget-time', `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`)
    );
  } else {
    const state = gadgetData.state ? structuredClone(gadgetData.state) : null;
    if (!state) return;
    const reading = read(state, now);
    box.classList.toggle('finished', reading.finished);
    box.classList.toggle('paused', !reading.running && !reading.finished && !reading.idle);
    box.append(el('div', 'gadget-label', reading.label), el('div', 'gadget-time', reading.idle ? '--:--' : formatMs(reading.ms)));
  }
  root.replaceChildren(box);
}

// ---------- 受信 ----------

window.streamAPI.onData((data) => {
  if (kind === 'telop') renderTelop(data);
  else if (kind === 'comments') renderComments(data);
  else if (kind === 'freeTelop') renderFreeTelop(data);
  else {
    gadgetData = data || {};
    renderGadget();
  }
  recheckCapture();
});

// ---------- クリックの受け取り ----------
// 普段はクリックを下の窓へ素通りさせ、描かれている部分の上にいる間だけ受け取る。
// そこをクリックすると操作窓（キャンセル・移動・サイズ・×）が出る。
const HOT_PARTS = [
  '.telop-title',                    // テロップ：スレ名の帯
  '.telop-shown',                    // テロップ：表示中の文字
  '.telop:not(.bg-none) .telop-bg',  // テロップ：背景を付けているときはその背景
  '.comment',                        // 配信コメント
  '.free-telop-text',                // 自由テロップの文字
  '.gadget'                          // 時計・タイマーの本体
].join(', ');
let capturing = false;

function setCapture(capture) {
  if (capture === capturing) return;
  capturing = capture;
  document.body.classList.toggle('capturing', capture);
  window.streamAPI.setCapture(capture);
}

function isHot(target) {
  const part = target instanceof Element ? target.closest(HOT_PARTS) : null;
  if (!part) return false;
  // 背景は描かれていれば対象。それ以外は中身が空（まだ読んでいないテロップなど）なら対象にしない
  return part.matches('.telop-bg') || part.textContent.trim() !== '';
}

let pointer = null; // 最後にマウスがあった位置（窓の中）

document.addEventListener('mousemove', (event) => {
  pointer = { x: event.clientX, y: event.clientY };
  setCapture(isHot(event.target));
});
document.addEventListener('mouseleave', () => {
  pointer = null;
  setCapture(false);
});

/** 表示を描き直したあと、マウスを動かさなくても対象かどうかを判定し直す */
function recheckCapture() {
  if (pointer) setCapture(isHot(document.elementFromPoint(pointer.x, pointer.y)));
}
document.addEventListener('mousedown', (event) => {
  if (event.button === 0 && isHot(event.target)) window.streamAPI.windowClicked({ x: event.clientX, y: event.clientY });
});

// 操作窓を開いている間は、窓の範囲を点線の枠で示す（大きさを変えるときの目安）
window.streamAPI.onOutline((on) => document.body.classList.toggle('outlined', on));

if (kind === 'clock' || kind === 'timer') {
  renderGadget();
  setInterval(renderGadget, 250);
}

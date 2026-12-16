import { createStampListWindow } from './stamp-list-window.js';
import { resolveAsset } from './connection-target.js';
// js/stamps.js
// ==============================
// スタンプ一覧・送信まわり
// ==============================
// 一覧の見た目の決まりは docs/mock/stamp-list/index.html。
// タブ：'' = 全部（マスター）／ '__none' = 未分類 ／ それ以外 = カテゴリID
const ALL = '';
const NONE = '__none';
const NAME_MAX = 10;
const tagOrder = new Intl.Collator('ja', { numeric: true });
let tagCounts = {};
let tagListView = null;
const tagSearchKey = name => name.normalize('NFKC').toLowerCase().trim();
const CAT_MAX = 30;
const LISTENER_BATCH = 100;
const PAGE_SIZES = [30, 50, 100, 0];
let currentCategoryFilter = ALL;
let currentPage = 1;
let CATEGORY_MAP = {};
let CATEGORY_LIST = [];
let categorySignature = null;
let role = null; // 'host' or 'viewer'
// 整理中に選んだスタンプ（ページやタブを移っても残す）
const selectedUrls = new Set();
// ドラッグ中：{ urls, from }。ドラッグ中に一覧が届いたら、終わってから描き直す
let dragState = null;
let renderPending = false;
// 「＋ 新しいカテゴリ」の名前入力を開いているとき：{ urls, box }
let creatingCategory = null;
if (window.stampEditMode === undefined) {
  window.stampEditMode = false;
}

const nameLength = (value) => [...String(value || '')].length;
const isSorting = () => window.stampEditMode === true;
const isHostRole = () => getCurrentRole() === 'host';
function listenerCategoryPermission() {
  return window.otsumamiRemoteStampConfig?.listenerCategoryPermission || 'none';
}
function canCreateCategory() {
  return isHostRole() || ['create', 'both'].includes(listenerCategoryPermission());
}
function canDeleteCategory() {
  return isHostRole() || listenerCategoryPermission() === 'both';
}
// 1ページの件数は配信者が決めて全員に効く（0 = 分けない）。届く前は30
function getPageSize() {
  const value = Number(window.otsumamiRemoteStampConfig?.stampListPageSize ?? window.otsumamiStampConfig?.stampListPageSize ?? 30);
  return PAGE_SIZES.includes(value) ? value : 30;
}
function connected() {
  return window.otsumamiWs && window.otsumamiWs.readyState === WebSocket.OPEN;
}
function stampCategoriesOf(info) {
  return Array.isArray(info?.category) ? info.category : [];
}
function inFilter(info, filter = currentCategoryFilter) {
  const categories = stampCategoriesOf(info);
  if (filter === ALL) return true;
  if (filter === NONE) return categories.length === 0;
  return categories.includes(filter);
}
function categoryLabel(id) {
  return CATEGORY_MAP[id] || id;
}

function updateCategories(categories) {
  const signature = JSON.stringify(categories);
  if (signature === categorySignature) return;
  categorySignature = signature;
  CATEGORY_MAP = Object.create(null);
  CATEGORY_LIST = [];
  if (Array.isArray(categories)) {
    categories.forEach(c => {
      if (c && c.id && c.label) {
        CATEGORY_MAP[c.id] = c.label;
        CATEGORY_LIST.push({ id: c.id, label: c.label });
      }
    });
  }
  // 見ていたカテゴリが消えたら「全部」に戻す
  if (currentCategoryFilter !== ALL && currentCategoryFilter !== NONE && !CATEGORY_MAP[currentCategoryFilter]) {
    currentCategoryFilter = ALL;
    currentPage = 1;
  }
  renderCategoryUI();
}

function renderCategoryUI() {
  renderCategoryFilterButtons();
  renderCategorySelectOptions();
  renderCategoryListForHost();
}

// タブの件数（一覧を1回なめるだけ）
function countByTab() {
  const counts = { [ALL]: 0, [NONE]: 0 };
  CATEGORY_LIST.forEach(c => { counts[c.id] = 0; });
  currentStampImages.forEach((url) => {
    const categories = stampCategoriesOf(findStampMeta(url));
    counts[ALL] += 1;
    if (!categories.length) counts[NONE] += 1;
    categories.forEach(id => { if (id in counts) counts[id] += 1; });
  });
  return counts;
}

function makeTab(id, label, count, extraClass = '') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `su-tab ${extraClass}`.trim();
  btn.dataset.filter = id;
  btn.setAttribute('role', 'tab');
  btn.setAttribute('aria-selected', String(currentCategoryFilter === id));
  const name = document.createElement('span');
  name.className = 'su-tag-name';
  name.textContent = label;
  btn.title = label;
  const badge = document.createElement('span');
  badge.className = 'su-badge';
  badge.textContent = String(count ?? 0);
  btn.append(name, badge);
  return btn;
}

function makeCreatingBox() {
  const box = document.createElement('span');
  box.className = 'su-tab-input';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = NAME_MAX * 2; // 絵文字などは2つ分に数えられるので、数は下で見る
  input.placeholder = 'カテゴリ名';
  const count = document.createElement('span');
  count.className = 'su-cap';
  count.textContent = `0/${NAME_MAX}`;
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'su-b su-small su-main';
  ok.textContent = '作成';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'su-b su-small su-text';
  cancel.textContent = 'やめる';
  box.append(input, count, ok, cancel);
  input.addEventListener('input', () => { count.textContent = `${nameLength(input.value.trim())}/${NAME_MAX}`; });
  const done = () => {
    const urls = creatingCategory?.urls || [];
    if (createCategory(input.value, urls)) {
      creatingCategory = null;
      if (urls.length) selectedUrls.clear();
      renderStampList();
    }
  };
  ok.addEventListener('click', (e) => { e.stopPropagation(); done(); });
  cancel.addEventListener('click', (e) => { e.stopPropagation(); creatingCategory = null; renderCategoryFilterButtons(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); done(); }
    if (e.key === 'Escape') cancel.click();
  });
  setTimeout(() => input.focus());
  return box;
}

function renderCategoryFilterButtons() {
  const container = document.getElementById('stampCategoryFilterButtons');
  if (!container) return;
  bindTabEvents(container);
  const counts = tagCounts = countByTab();
  const creatingBox = creatingCategory?.box;
  if (creatingBox) creatingBox.remove();
  container.replaceChildren(
    makeTab(ALL, '全部', counts[ALL], 'su-master'),
    makeTab(NONE, '未分類', counts[NONE], 'su-uncat')
  );
  if (currentCategoryFilter !== ALL && currentCategoryFilter !== NONE) {
    container.appendChild(makeTab(currentCategoryFilter, categoryLabel(currentCategoryFilter), counts[currentCategoryFilter]));
  }
  const heading = document.getElementById('stampCurrentTag');
  if (heading) {
    heading.textContent = currentCategoryFilter === ALL ? '全部'
      : currentCategoryFilter === NONE ? '未分類' : categoryLabel(currentCategoryFilter);
    document.getElementById('stampCurrentTagCount').textContent = `${counts[currentCategoryFilter] ?? 0}件`;
  }
  if (isSorting() && canCreateCategory()) {
    if (creatingCategory) {
      if (!creatingCategory.box) creatingCategory.box = makeCreatingBox();
      container.appendChild(creatingCategory.box);
    } else {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'su-tab su-add';
      add.dataset.add = '1';
      const full = CATEGORY_LIST.length >= CAT_MAX;
      add.textContent = full ? `上限${CAT_MAX}個` : '＋ 新しいカテゴリ';
      add.disabled = full;
      container.appendChild(add);
    }
  }
  const selected = container.querySelector('[aria-selected="true"]');
  if (selected) {
    container.scrollLeft = Math.max(0, selected.offsetLeft + selected.offsetWidth - container.clientWidth);
  }
  bindTagList();
  renderTagList();
}

function setTagPanel(open, focus = false) {
  const panel = document.getElementById('stampTagsPanel');
  const toggle = document.getElementById('stampTagsToggle');
  panel.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (focus) (open ? document.getElementById('stampTagsSearch') : toggle).focus({ preventScroll:true });
}

function bindTagList() {
  const panel = document.getElementById('stampTagsPanel');
  const toggle = document.getElementById('stampTagsToggle');
  const list = document.getElementById('stampTagsList');
  if (!panel || panel.dataset.bound) return;
  panel.dataset.bound = 'true';
  bindTabEvents(list);
  setTagPanel(true);
  toggle.addEventListener('click', () => setTagPanel(panel.hidden, true));
  toggle.addEventListener('dragover', event => {
    if (!dragState) return;
    event.preventDefault();
    setTagPanel(true);
  });
  document.getElementById('stampTagsClose').addEventListener('click', () => setTagPanel(false, true));
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) setTagPanel(false, true);
  });
  const search = document.getElementById('stampTagsSearch');
  search.addEventListener('input', () => {
    list.scrollTop = 0;
    renderTagList();
  });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) list.querySelector('button')?.click();
  });
}

function renderTagList() {
  const list = document.getElementById('stampTagsList');
  if (!list) return;
  const term = tagSearchKey(document.getElementById('stampTagsSearch').value);
  if (tagListView?.list !== list || tagListView.categories !== CATEGORY_LIST || tagListView.term !== term) {
    const scrollTop = list.scrollTop;
    const categories = CATEGORY_LIST.filter(tag => tagSearchKey(tag.label).includes(term))
      .sort((a, b) => tagOrder.compare(a.label, b.label));
    document.getElementById('stampTagsCount').textContent = `${CATEGORY_LIST.length}件`;
    const buttons = categories.map(({ id, label }) => {
      const button = makeTab(id, label, tagCounts[id], 'su-tag-choice');
      button.removeAttribute('role');
      button.removeAttribute('aria-selected');
      return button;
    });
    if (buttons.length) {
      list.replaceChildren(...buttons);
    } else {
      const empty = document.createElement('p');
      empty.className = 'su-hint';
      empty.textContent = term ? '一致するタグはありません' : 'タグはまだありません';
      list.replaceChildren(empty);
    }
    tagListView = { list, categories: CATEGORY_LIST, term, buttons };
    list.scrollTop = scrollTop;
  }
  // 絞り込みだけなら同じボタンを使い続け、フォーカスと左欄の位置を保つ。
  for (const button of tagListView.buttons) {
    const id = button.dataset.filter;
    const pressed = String(currentCategoryFilter === id);
    if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    const badge = button.lastElementChild;
    const count = String(tagCounts[id] ?? 0);
    if (badge.textContent !== count) badge.textContent = count;
  }
}

function renderCategorySelectOptions() {
  const select = document.getElementById('stampCategorySelect');
  if (!select) return;
  const current = select.value;
  select.replaceChildren();
  CATEGORY_LIST.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.label;
    select.appendChild(opt);
  });
  if (current && CATEGORY_MAP[current]) select.value = current;
}

// 設定の「カテゴリ」ページ：名前の変更は配信者だけ、削除は配信者と許可されたリスナー
function renderCategoryListForHost() {
  const container = document.getElementById('categoryListContainer');
  if (!container) return;
  const counts = countByTab();
  const host = isHostRole();
  const deletable = canDeleteCategory();
  container.replaceChildren();
  CATEGORY_LIST.forEach(c => {
    const row = document.createElement('div');
    row.className = 'su-cat-row';
    const name = document.createElement('span');
    name.className = 'su-name';
    name.textContent = c.label;
    const badge = document.createElement('span');
    badge.className = 'su-badge';
    badge.textContent = `${counts[c.id] ?? 0}件`;
    row.append(name, badge);
    if (host) {
      const rename = document.createElement('button');
      rename.type = 'button';
      rename.className = 'su-b su-small su-text';
      rename.textContent = '名前を変更';
      rename.addEventListener('click', () => renameCategory(c));
      row.appendChild(rename);
    }
    if (deletable) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'su-b su-small su-text su-danger';
      del.textContent = '削除';
      del.addEventListener('click', () => deleteCategory(c));
      row.appendChild(del);
    }
    container.appendChild(row);
  });
  const total = document.getElementById('stampCategoryTotal');
  if (total) total.textContent = `今 ${CATEGORY_LIST.length}個`;
  const newRow = document.getElementById('stampNewCategoryRow');
  if (newRow) newRow.hidden = !canCreateCategory();
}

// ---------- カテゴリの操作（サーバーへ送る） ----------
function notConnected() {
  showStampToast('配信者につながっていません');
  return false;
}
function checkName(raw) {
  const label = String(raw || '').trim();
  if (!label) return null;
  if (nameLength(label) > NAME_MAX) { showStampToast(`名前は${NAME_MAX}文字までです`); return null; }
  return label;
}
function createCategory(raw, urls = []) {
  const label = checkName(raw);
  if (!label) return false;
  if (CATEGORY_LIST.length >= CAT_MAX) { showStampToast(`カテゴリは${CAT_MAX}個までです`); return false; }
  if (CATEGORY_LIST.some(c => c.label === label)) { showStampToast('同じ名前のカテゴリがあります'); return false; }
  if (!checkBatch(urls)) return false;
  if (!connected() || typeof window.otsumamiWS?.sendStampCategoryCreate !== 'function') return notConnected();
  window.otsumamiWS.sendStampCategoryCreate(label, urls);
  return true;
}
function renameCategory(category) {
  const label = checkName(prompt(`新しい名前（${NAME_MAX}文字まで）`, category.label));
  if (!label || label === category.label) return;
  if (!connected()) return notConnected();
  window.otsumamiWS.sendStampCategoryRename(category.id, label);
}
function deleteCategory(category) {
  if (!confirm(`カテゴリ「${category.label}」を削除します。\nスタンプは消えず、「全部」に残ります。続けますか？`)) return;
  if (!connected()) return notConnected();
  window.otsumamiWS.sendStampCategoryDeleteRequest(category.id);
}
function deleteCategoryById(id) {
  const category = CATEGORY_LIST.find(c => c.id === id);
  if (category && canDeleteCategory()) deleteCategory(category);
}
// リスナーが1回で付け外しできるのは100件まで（サーバーも同じ数で断る）
function checkBatch(urls) {
  if (!isHostRole() && urls.length > LISTENER_BATCH) {
    showStampToast(`一度に動かせるのは${LISTENER_BATCH}件までです`);
    return false;
  }
  return true;
}
// タブへ落としたとき：「全部」「未分類」からは追加、カテゴリからは移動、「未分類」へは解除
function dropOnCategory(urls, from, to) {
  if (!urls.length || !checkBatch(urls)) return;
  if (!connected()) return notConnected();
  const ws = window.otsumamiWS;
  if (to === NONE) {
    if (from === ALL || from === NONE) {
      const categories = [...new Set(urls.flatMap(url => stampCategoriesOf(findStampMeta(url))))].filter(id => CATEGORY_MAP[id]);
      if (!categories.length) { showStampToast('どのカテゴリにも入っていません'); return; }
      ws.sendStampCategoriesBatch(urls, categories, 'remove');
    } else {
      ws.sendStampCategoryRemoveFromStamps(urls, from);
    }
  } else if (from === ALL || from === NONE) {
    ws.sendStampCategoryAddToStamps(urls, to);
  } else if (from === to) {
    showStampToast('同じカテゴリです');
    return;
  } else {
    ws.sendStampCategoryMove(urls, from, to);
  }
  selectedUrls.clear();
  renderStampList();
}

// ---------- 知らせ（元に戻すボタン付き） ----------
let toastTimer = null;
function showStampToast(text, undo = null) {
  const toast = document.getElementById('stampUndoToast');
  if (!toast) {
    if (window.showToast) window.showToast(text, 'info');
    return;
  }
  toast.querySelector('.su-toast-text').textContent = text;
  const button = toast.querySelector('.su-toast-btn');
  button.hidden = !undo;
  button.onclick = undo ? () => { toast.hidden = true; undo(); } : null;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, undo ? 8000 : 3000);
}

function describeEntry(entry) {
  const label = (id) => `「${categoryLabel(id)}」`;
  if (entry.type === 'create') return `カテゴリ「${entry.label}」を作りました${entry.count ? `（${entry.count}件）` : ''}`;
  if (entry.type === 'delete') return `カテゴリ「${entry.label}」を削除しました`;
  if (entry.type === 'rename') return `カテゴリの名前を「${entry.from}」から「${entry.to}」に変えました`;
  const changes = Array.isArray(entry.changes) ? entry.changes : [];
  const removed = changes.filter(c => c.op === 'remove');
  const added = changes.filter(c => c.op === 'add');
  const count = Math.max(0, ...changes.map(c => c.count || 0));
  if (removed.length === 1 && added.length === 1) return `${count}件を${label(removed[0].category)}から${label(added[0].category)}へ移しました`;
  if (added.length) return `${count}件を${added.map(c => label(c.category)).join('・')}に入れました`;
  if (removed.length === 1) return `${count}件を${label(removed[0].category)}から外しました`;
  return `${count}件をカテゴリから外しました`;
}
function sendUndo(id, until = false) {
  if (!connected()) return notConnected();
  window.otsumamiWS.sendStampCategoryUndo(id, until);
}

// 配信者：設定の「カテゴリ」に出す操作の履歴
function formatWhen(at) {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
function renderCategoryHistory(entries) {
  const box = document.getElementById('stampCategoryHistory');
  if (!box) return;
  box.replaceChildren();
  if (!Array.isArray(entries) || !entries.length) {
    const empty = document.createElement('div');
    empty.className = 'su-hint';
    empty.textContent = 'まだ操作はありません。';
    box.appendChild(empty);
    return;
  }
  entries.forEach((entry, index) => {
    const row = document.createElement('div');
    row.className = 'su-history-row' + (entry.undone ? ' is-undone' : '');
    const when = document.createElement('span');
    when.className = 'su-when';
    when.textContent = formatWhen(entry.at);
    const who = document.createElement('span');
    who.className = 'su-cap';
    who.textContent = entry.by === 'host' ? '配信者' : `リスナー${entry.who ? `（${entry.who}）` : ''}`;
    const what = document.createElement('span');
    what.className = 'su-what';
    what.textContent = describeEntry(entry);
    row.append(when, who, what);
    if (!entry.undone) {
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'su-b su-small su-text';
      undo.textContent = '元に戻す';
      undo.addEventListener('click', () => sendUndo(entry.id));
      row.appendChild(undo);
    }
    // 新しい順に並んでいるので、自分より上（新しい）に戻していないものがあれば「この時点まで」を出す
    if (index > 0 && entries.slice(0, index + 1).some(e => !e.undone)) {
      const until = document.createElement('button');
      until.type = 'button';
      until.className = 'su-b su-small su-text';
      until.textContent = 'この時点まで戻す';
      until.addEventListener('click', () => {
        if (confirm('この操作と、それより後のカテゴリの操作をまとめて元に戻します。続けますか？')) sendUndo(entry.id, true);
      });
      row.appendChild(until);
    }
    box.appendChild(row);
  });
}

window.addEventListener('websocket-message', (event) => {
  const data = event.detail;
  if (!data) return;
  if (data.type === 'stamp-category-recorded' && data.id && data.entry) {
    showStampToast(describeEntry(data.entry), () => sendUndo(data.id));
  } else if (data.type === 'stamp-category-undone') {
    showStampToast(Array.isArray(data.ids) && data.ids.length ? '元に戻しました' : 'もう元に戻してあります');
  } else if (data.type === 'stamp-category-history') {
    renderCategoryHistory(data.entries);
  }
});

// サーバー管理のスタンプリスト（URL配列）
let currentStampImages = [];
let newestStampImages = [];
let stampListOrder = 'newest';
const displayedStampImages = () => stampListOrder === 'manual' ? currentStampImages : newestStampImages;
const canReorderStamps = () => stampListOrder === 'manual' && isHostRole();
const stampCreatedAt = ({ createdAt }) => Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0;

// サーバーから来たスタンプオブジェクト一式（カテゴリなどメタ情報用）
let stampMetaList = [];

// ★ P2性能: url → メタの O(1) 検索インデックス（従来は描画ごとに
// stampMetaList.find の線形走査で、1,100件で O(n²) になっていた）
let stampMetaByUrl = new Map();

function rebuildStampMetaIndex() {
  stampMetaByUrl = new Map();
  stampMetaList.forEach((s) => {
    if (s && typeof s.url === 'string') stampMetaByUrl.set(s.url, s);
  });
}

function findStampMeta(url) {
  return stampMetaByUrl.get(url) || null;
}


// ★ 追加：ドラッグ中のスタンプURL
let draggingStampUrl = null;

// 最近使ったスタンプ（URLベース）
let recentStampUrls = [];
const RECENT_STAMP_LIMIT = 10;


// 今のロールを取り直すヘルパー（グローバル）
function getCurrentRole() {
  const r =
    window.state?.role || window.otsumamiRole ||
    appPrefs.getItem('otsumami-role') ||
    "viewer";
  role = r;
  return r;
}


// ==============================
// サーバからのスタンプリスト更新入口
// ==============================

window.otsumamiStamp = window.otsumamiStamp || {};

// stamps: [{ id, url, enabled, lastUsedAt, ... }, ...]
window.otsumamiStamp.updateStampListFromServer = function (stamps, socket = null) {
  if (!Array.isArray(stamps)) return;

  const enabled = stamps.filter(
    (s) =>
      s &&
      s.enabled !== false &&
      typeof s.url === 'string' &&
      s.url.length > 0
  ).map((stamp) => ({
    ...stamp,
    // 本体の管理画面と配信中の使用通知で同じURLを使う。
    url: resolveAsset(stamp.url, socket),
    thumbUrl: resolveAsset(stamp.thumbUrl, socket),
    staticThumbUrl: resolveAsset(stamp.staticThumbUrl, socket)
  }));

  if (!enabled.length) {
    console.log('[Stamps] サーバからのスタンプリストは空');
    currentStampImages = [];
    newestStampImages = [];
    stampMetaList = [];
    rebuildStampMetaIndex();
    recentStampUrls = [];
    renderRecentStamps();
    renderStampList();
    return;
  }

  // 手動順を保ち、登録日時の新しい順は表示用に別に作る。
  stampMetaList = enabled;
  rebuildStampMetaIndex();
  currentStampImages = enabled.map((s) => s.url);
  newestStampImages = enabled.slice().sort((a, b) => stampCreatedAt(b) - stampCreatedAt(a)).map(s => s.url);

  // ★ lastUsedAt は「最近使ったスタンプ欄」だけで使う
  const sortedByLastUsed = [...enabled].sort((a, b) => {
    const aT = a.lastUsedAt || 0;
    const bT = b.lastUsedAt || 0;
    return bT - aT;
  });

  recentStampUrls = sortedByLastUsed
    .filter((s) => typeof s.url === 'string' && s.url.length > 0 && s.lastUsedAt)
    .map((s) => s.url)
    .slice(0, RECENT_STAMP_LIMIT);

  console.log(
    '[Stamps] サーバからのスタンプリストを反映:',
    currentStampImages.length,
    '件'
  );

  renderRecentStamps();
  renderStampList();
};

// ==============================
// ユーティリティ
// ==============================

// ※ 以前使っていた「一覧先頭に持ってくる」用関数（今は未使用）
//   → クリックで位置が動くと連打しづらいので、挙動から撤廃
function bumpStampToFront(url) {
  const idx = currentStampImages.indexOf(url);
  if (idx === -1) return;
  currentStampImages.splice(idx, 1);
  currentStampImages.unshift(url);
  renderStampList();
}

// 最近使ったスタンプの更新
function updateRecentStamps(url) {
  if (!url) return;

  // 既に含まれていたら一度取り除く
  recentStampUrls = recentStampUrls.filter((u) => u !== url);

  // 先頭に追加
  recentStampUrls.unshift(url);

  // 上限を超えた分は切り捨て
  if (recentStampUrls.length > RECENT_STAMP_LIMIT) {
    recentStampUrls.length = RECENT_STAMP_LIMIT;
  }

  renderRecentStamps();
}

function applyStampUsage(url, lastUsedAt = Date.now()) {
  const stamp = findStampMeta(url);
  if (!stamp) return;

  stamp.lastUsedAt = lastUsedAt;
  updateRecentStamps(stamp.url);
}

function isVideoUrl(url) {
  const lower = (url || '').toLowerCase().split('?')[0];
  return lower.endsWith('.webm') || lower.endsWith('.mp4');
}

function isGifUrl(url) {
  const lower = (url || '').toLowerCase().split('?')[0];
  return lower.endsWith('.gif');
}

function isStaticThumbnailPreviewEnabled() {
  // リスナーはホストの設定に従う。設定が届く前も静止画だけにする。
  if (!window.electronAPI) return window.otsumamiRemoteStampConfig?.staticThumbnailPreview !== false;
  return window.otsumamiStampConfig?.staticThumbnailPreview
    ?? (appPrefs.getItem('otsumamiStaticThumbnailPreview') === 'true');
}

function applyStaticThumbnailPreviewSetting(enabled) {
  if (!window.electronAPI) return;
  window.otsumamiStampConfig = window.otsumamiStampConfig || {};
  window.otsumamiStampConfig.staticThumbnailPreview = !!enabled;
  appPrefs.setItem('otsumamiStaticThumbnailPreview', enabled ? 'true' : 'false');
}

function isThumbnailHoverZoomEnabled() {
  if (window.otsumamiStampConfig && window.otsumamiStampConfig.thumbnailHoverZoom === true) {
    return true;
  }
  return appPrefs.getItem('otsumamiThumbnailHoverZoom') === 'true';
}

function applyThumbnailHoverZoomSetting(enabled) {
  window.otsumamiStampConfig = window.otsumamiStampConfig || {};
  window.otsumamiStampConfig.thumbnailHoverZoom = !!enabled;
  appPrefs.setItem('otsumamiThumbnailHoverZoom', enabled ? 'true' : 'false');
  if (!enabled) {
    hideThumbHoverPreview();
  }
}

let thumbHoverPreviewEl = null;
let hoveredStamp = null;

function ensureThumbHoverPreviewElement() {
  if (thumbHoverPreviewEl) return thumbHoverPreviewEl;
  thumbHoverPreviewEl = document.createElement('div');
  thumbHoverPreviewEl.id = 'stampThumbHoverPreview';
  thumbHoverPreviewEl.className = 'stamp-thumb-hover-preview';
  const img = document.createElement('img');
  img.alt = '';
  thumbHoverPreviewEl.appendChild(img);
  document.body.appendChild(thumbHoverPreviewEl);
  return thumbHoverPreviewEl;
}

function hideThumbHoverPreview() {
  hoveredStamp = null;
  if (!thumbHoverPreviewEl) return;
  thumbHoverPreviewEl.classList.remove('visible');
  const image = thumbHoverPreviewEl.querySelector('img');
  image.onload = null;
  image.onerror = null;
  if (!image.complete) image.removeAttribute('src');
}

const THUMB_HOVER_ZOOM_SIZE = 256;

function versionedThumbUrl(info, rawUrl) {
  if (!rawUrl) return '';
  const thumbVersion = info && Number.isFinite(Number(info.thumbUpdatedAt))
    ? Number(info.thumbUpdatedAt)
    : (info && Number.isFinite(Number(info.createdAt)) ? Number(info.createdAt) : 0);
  const resolved = resolveAsset(rawUrl);
  return thumbVersion ? `${resolved}${resolved.includes('?') ? '&' : '?'}v=${thumbVersion}` : resolved;
}

function animatedThumbUrl(info) {
  return isGifUrl(info?.thumbUrl) ? versionedThumbUrl(info, info.thumbUrl) : '';
}

function resolveHoverZoomImageUrl(url, info) {
  if (isStaticThumbnailPreviewEnabled()) return animatedThumbUrl(info) || resolvePreviewThumbUrl(info);

  // 動画は静止画サムネイルを拡大表示
  if (isVideoUrl(url)) {
    if (info?.staticThumbUrl) {
      return versionedThumbUrl(info, info.staticThumbUrl);
    }
    if (info?.id) {
      return versionedThumbUrl(info, `/stamps/thumbs/${info.id}.png`);
    }
    return resolvePreviewThumbUrl(info);
  }

  // 静止画・GIFは元ファイルを優先（解像度が高い）
  if (url) {
    return versionedThumbUrl(info, url);
  }

  return resolvePreviewThumbUrl(info);
}

function positionThumbHoverPreview(event) {
  if (!thumbHoverPreviewEl) return;

  const margin = 12;
  const width = thumbHoverPreviewEl.offsetWidth || THUMB_HOVER_ZOOM_SIZE + 12;
  const height = thumbHoverPreviewEl.offsetHeight || THUMB_HOVER_ZOOM_SIZE + 12;

  let left = event.clientX + margin;
  let top = event.clientY + margin;

  if (left + width > window.innerWidth - margin) {
    left = event.clientX - width - margin;
  }
  if (top + height > window.innerHeight - margin) {
    top = event.clientY - height - margin;
  }

  thumbHoverPreviewEl.style.left = `${Math.max(margin, left)}px`;
  thumbHoverPreviewEl.style.top = `${Math.max(margin, top)}px`;
}

function attachStampHoverZoom(thumbEl, url, info) {
  if (!isThumbnailHoverZoomEnabled()) return;

  const showPreview = (event) => {
    if (thumbEl.classList.contains('dragging')) return;
    const src = resolveHoverZoomImageUrl(url, info);
    if (!src) return;

    hideThumbHoverPreview();
    hoveredStamp = thumbEl;
    const preview = ensureThumbHoverPreviewElement();
    const img = preview.querySelector('img');

    const showAtCursor = (cursorEvent) => {
      if (hoveredStamp !== thumbEl || !thumbEl.isConnected) return;
      preview.classList.add('visible');
      positionThumbHoverPreview(cursorEvent);
    };

    img.onload = () => showAtCursor(event);
    img.onerror = () => {
      const fallback = resolvePreviewThumbUrl(info);
      if (!fallback || img.src === fallback) return;
      img.src = fallback;
    };

    if (img.src === src && img.complete && img.naturalWidth > 0) {
      showAtCursor(event);
      return;
    }

    img.src = src;
    if (img.complete && img.naturalWidth > 0) {
      showAtCursor(event);
    }
  };

  thumbEl.addEventListener('mouseenter', showPreview);
  thumbEl.addEventListener('mousemove', (event) => {
    if (!thumbHoverPreviewEl?.classList.contains('visible')) return;
    positionThumbHoverPreview(event);
  });
  thumbEl.addEventListener('mouseleave', () => {
    if (hoveredStamp === thumbEl) hideThumbHoverPreview();
  });
}

function resolvePreviewThumbUrl(info) {
  if (!info) return '';

  const useStatic = isStaticThumbnailPreviewEnabled();
  if (useStatic) {
    const staticThumb = [info.staticThumbUrl, info.thumbUrl].find(url => /\.(?:png|jpe?g)(?:[?#]|$)/i.test(url || ''));
    return versionedThumbUrl(info, staticThumb || (info.id ? `/stamps/thumbs/${info.id}.png` : ''));
  }

  return versionedThumbUrl(info, info.thumbUrl);
}

// 一覧は表示範囲内のキャッシュだけを見る。キャッシュにないGIFは取得しない。
const cachedGifPreviews = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    cachedGifPreviews.unobserve(target);
    showCachedGif(target).catch(() => {});
  }
});

async function showCachedGif(image) {
  if (!image.isConnected || !isStaticThumbnailPreviewEnabled()) return;
  const url = new URL(image.dataset.cachedGif, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/stamps/thumbs/')) return;
  const response = await fetch(url, { cache: 'only-if-cached', mode: 'same-origin', redirect: 'error' });
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/gif') return;
  const gif = await response.blob();
  if (!image.isConnected || !isStaticThumbnailPreviewEnabled()) return;

  const previous = image.getAttribute('src');
  const objectUrl = URL.createObjectURL(gif);
  const release = () => {
    URL.revokeObjectURL(objectUrl);
    image.removeEventListener('load', release);
    image.removeEventListener('error', fallback);
  };
  const fallback = () => {
    release();
    if (previous) image.src = previous;
    else image.removeAttribute('src');
  };
  image.addEventListener('load', release, { once: true });
  image.addEventListener('error', fallback, { once: true });
  image.src = objectUrl;
}

function resetStampPreviews(container) {
  if (hoveredStamp && container.contains(hoveredStamp)) hideThumbHoverPreview();
  for (const image of container.querySelectorAll('[data-cached-gif]')) cachedGifPreviews.unobserve(image);
  container.replaceChildren();
}

function createStampPreviewMedia(url, info, { lazy = false } = {}) {
  const isVideo = isVideoUrl(url);
  const isGif = isGifUrl(url);
  const isAnimatedSource = isVideo || isGif;
  const img = document.createElement('img');
  if (lazy) img.loading = 'lazy';
  const previewThumbUrl = resolvePreviewThumbUrl(info);
  const useStatic = isStaticThumbnailPreviewEnabled();
  const src = previewThumbUrl || (!useStatic && !isAnimatedSource ? resolveAsset(url) : '');

  img.alt = url;
  img.className = 'stamp-thumb-media';

  img.addEventListener('error', () => {
    if (useStatic) {
      if (!img.naturalWidth) img.alt = '静止画なし';
      return;
    }
    if (img.dataset.fallbackApplied === 'true') return;
    img.dataset.fallbackApplied = 'true';
    const fallback = info?.thumbUrl ? resolveAsset(info.thumbUrl) : (!isAnimatedSource ? resolveAsset(url) : '');
    if (fallback && img.src !== fallback) img.src = fallback;
  });

  if (src) img.src = src;
  if (useStatic) {
    const gif = animatedThumbUrl(info);
    if (gif) {
      img.dataset.cachedGif = gif;
      cachedGifPreviews.observe(img);
    }
  }
  return img;
}

function applyPreviewSizeFromStorage() {
  const saved = appPrefs.getItem('otsumamiStampPreviewSize');
  if (!saved) return;
  const previewSize = Number(saved);
  if (!Number.isFinite(previewSize)) return;
  document.documentElement.style.setProperty('--stamp-preview-size', `${previewSize}px`);
}

// ==============================
// 最近スタンプ欄描画
// ==============================

function renderRecentStamps() {
  const container = document.getElementById('recentStampList');
  if (!container) return;

  resetStampPreviews(container);

  recentStampUrls.forEach((url) => {
    const thumb = document.createElement('div');
    thumb.className = 'stamp-thumb';

      const lower = url.toLowerCase();
    const isVideo = lower.endsWith('.webm') || lower.endsWith('.mp4');

    // 動画の場合はバッジ表示用のクラスを追加
    if (isVideo) {
      thumb.classList.add('is-video');
    }

    const info = findStampMeta(url);
    const mediaEl = createStampPreviewMedia(url, info);
    thumb.appendChild(mediaEl);
    attachStampHoverZoom(thumb, url, info);

    // 最近欄は常に「送信専用」（整理モードは関与させない）
    thumb.addEventListener('click', () => {
      sendStampToOverlayOrHost(url);
    });

    container.appendChild(thumb);
  });
}

// ==============================
// スタンプ一覧描画
// ==============================

function makeListThumb(url, info) {
  const thumb = document.createElement('div');
  thumb.className = 'stamp-thumb';
  thumb.dataset.url = url;
  if (isVideoUrl(url)) thumb.classList.add('is-video');
  if (selectedUrls.has(url)) thumb.classList.add('selected');
  thumb.appendChild(createStampPreviewMedia(url, info, { lazy: true }));
  const check = document.createElement('span');
  check.className = 'su-check';
  thumb.appendChild(check);
  thumb.draggable = isSorting();
  attachStampHoverZoom(thumb, url, info);
  return thumb;
}

function pageNumbers(total, current) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const set = new Set([1, total, current - 1, current, current + 1].filter(n => n >= 1 && n <= total));
  const sorted = [...set].sort((a, b) => a - b);
  const out = [];
  sorted.forEach((n, i) => { if (i && n - sorted[i - 1] > 1) out.push('…'); out.push(n); });
  return out;
}

function renderPager(total, items, from, shownCount) {
  const pager = document.getElementById('stampPager');
  const info = document.getElementById('stampPagerInfo');
  const pagination = document.getElementById('stampPagination');
  if (pagination) pagination.hidden = total <= 1;
  if (info) info.textContent = items && total > 1 ? `${from + 1}–${from + shownCount} / ${items}` : '';
  if (!pager) return;
  bindPagerEvents(pager);
  pager.replaceChildren();
  if (total <= 1) return;
  const button = (label, page, { current = false, disabled = false, number = false } = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'su-b';
    b.textContent = label;
    b.dataset.page = String(page);
    if (number) b.dataset.number = '1';
    if (current) b.setAttribute('aria-pressed', 'true');
    b.disabled = disabled;
    pager.appendChild(b);
  };
  button('‹', currentPage - 1, { disabled: currentPage === 1 });
  pageNumbers(total, currentPage).forEach(n => {
    if (n === '…') {
      const gap = document.createElement('span');
      gap.className = 'su-gap';
      gap.textContent = '…';
      pager.appendChild(gap);
    } else {
      button(String(n), n, { current: n === currentPage, number: true });
    }
  });
  button('›', currentPage + 1, { disabled: currentPage === total });
}

function renderSortPanel() {
  const count = document.getElementById('stampSelCount');
  if (count) count.textContent = `${selectedUrls.size}件を選択`;
  const del = document.getElementById('stampDeleteButton');
  if (del) del.disabled = selectedUrls.size === 0;
  const ui = document.getElementById('stampUi');
  if (ui) ui.classList.toggle('is-sorting', isSorting());
  const panel = document.getElementById('stampSortPanel');
  if (panel) panel.hidden = !isSorting();
  const toggle = document.getElementById('stampEditToggleBtn');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(isSorting()));
    toggle.textContent = isSorting() ? '整理を終える' : '整理';
  }
}

let stampListWindow;

function renderStampList() {
  const container = document.getElementById('stampList');
  if (!container) return;
  // ドラッグ中に描き直すと、つかんでいるサムネが消えてしまうので、離してから描く
  if (dragState) { renderPending = true; return; }
  renderPending = false;
  bindListEvents(container);

  role = getCurrentRole();

  // 一覧から消えたスタンプは選択からも外す
  for (const url of [...selectedUrls]) if (!stampMetaByUrl.has(url)) selectedUrls.delete(url);

  const items = displayedStampImages().filter(url => inFilter(findStampMeta(url)));
  const per = getPageSize() || items.length || 1;
  const pages = Math.max(1, Math.ceil(items.length / per));
  currentPage = Math.min(Math.max(1, currentPage), pages);
  const from = (currentPage - 1) * per;
  const shown = items.slice(from, from + per);

  if (getPageSize() === 0 && shown.length > 100 && !isSorting()) {
    if (!stampListWindow) {
      resetStampPreviews(container);
      stampListWindow = createStampListWindow(container, url => makeListThumb(url, findStampMeta(url)), resetStampPreviews);
    }
    stampListWindow.setItems(shown);
  } else {
    stampListWindow?.destroy();
    stampListWindow = null;
    resetStampPreviews(container);
    renderWholeStampPage(container, shown);
  }

  renderPager(pages, items.length, from, shown.length);
  renderCategoryFilterButtons();
  renderCategoryListForHost();
  renderSortPanel();
  window.currentStampImages = [...displayedStampImages()];
}

function renderWholeStampPage(container, shown) {
  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'su-empty';
    empty.textContent = !currentStampImages.length
      ? 'まだスタンプがありません'
      : currentCategoryFilter === NONE
        ? 'すべてのスタンプがどこかのカテゴリに入っています'
        : 'このカテゴリにはまだスタンプがありません。「整理」からドラッグで入れられます';
    container.appendChild(empty);
  }
  const fragment = document.createDocumentFragment();
  shown.forEach(url => fragment.appendChild(makeListThumb(url, findStampMeta(url))));
  container.appendChild(fragment);
}

// ---------- 整理：選ぶ・タブへドラッグ・並び替え ----------
function setSorting(on) {
  window.stampEditMode = !!on;
  if (!on) {
    selectedUrls.clear();
    creatingCategory = null;
  }
  renderStampList();
}
function getSelectedStampUrls() {
  // 一覧の並び順で返す
  return displayedStampImages().filter(url => selectedUrls.has(url));
}
function clearStampSelection() {
  selectedUrls.clear();
  renderStampList();
}
function selectCurrentPage() {
  document.querySelectorAll('#stampList .stamp-thumb').forEach(t => selectedUrls.add(t.dataset.url));
  renderStampList();
}

function clearDragMarks() {
  document.querySelectorAll('#stampUi .dragging, #stampUi .insert-before, #stampUi .drop-over')
    .forEach(x => x.classList.remove('dragging', 'insert-before', 'drop-over'));
}

// 並び替え（配信者だけ）：見ている並び（タブ）の中で before の前に入れる。before が無ければ最後へ。
// 保存するのは今までどおり「全件の順番」
function reorderStamps(urls, beforeUrl) {
  const moving = currentStampImages.filter(u => urls.includes(u));
  const rest = currentStampImages.filter(u => !urls.includes(u));
  let at;
  if (beforeUrl && rest.includes(beforeUrl)) {
    at = rest.indexOf(beforeUrl);
  } else {
    const visible = rest.filter(u => inFilter(findStampMeta(u)));
    at = visible.length ? rest.indexOf(visible[visible.length - 1]) + 1 : rest.length;
  }
  rest.splice(at, 0, ...moving);
  currentStampImages = rest;
  if (typeof window.otsumamiWS?.sendStampReorderRequest === 'function') {
    window.otsumamiWS.sendStampReorderRequest(currentStampImages);
  }
}
// ページ番号へ落としたとき：そのページの先頭へ
function reorderToPage(urls, page) {
  const per = getPageSize();
  if (!per) return;
  const visible = currentStampImages.filter(u => !urls.includes(u) && inFilter(findStampMeta(u)));
  reorderStamps(urls, visible[(page - 1) * per] || null);
  currentPage = page;
}

function bindListEvents(container) {
  if (container.dataset.suBound) return;
  container.dataset.suBound = '1';
  const order = document.getElementById('stampListOrder');
  if (order) {
    order.value = stampListOrder;
    order.addEventListener('change', () => {
      stampListOrder = order.value === 'manual' ? 'manual' : 'newest';
      currentPage = 1;
      renderStampResultsFromTop();
    });
  }

  container.addEventListener('click', (e) => {
    const thumb = e.target.closest('.stamp-thumb');
    if (!thumb) return;
    const url = thumb.dataset.url;
    if (isSorting()) {
      if (selectedUrls.has(url)) selectedUrls.delete(url); else selectedUrls.add(url);
      thumb.classList.toggle('selected', selectedUrls.has(url));
      renderSortPanel();
      return;
    }
    sendStampToOverlayOrHost(url);
  });

  container.addEventListener('dragstart', (e) => {
    const thumb = e.target.closest('.stamp-thumb');
    if (!thumb || !isSorting()) { e.preventDefault(); return; }
    hideThumbHoverPreview();
    const url = thumb.dataset.url;
    const urls = selectedUrls.has(url) ? getSelectedStampUrls() : [url];
    dragState = { urls, from: currentCategoryFilter };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-otsumami-stamps', String(urls.length));
    container.querySelectorAll('.stamp-thumb').forEach(t => { if (urls.includes(t.dataset.url)) t.classList.add('dragging'); });
    if (urls.length > 1) {
      const ghost = document.createElement('div');
      ghost.style.cssText = 'position:absolute;top:-200px;padding:6px 10px;border-radius:6px;background:#2f6bd6;color:#fff;font-size:13px';
      ghost.textContent = `${urls.length}件`;
      document.body.appendChild(ghost);
      e.dataTransfer.setDragImage(ghost, 10, 10);
      setTimeout(() => ghost.remove());
    }
  });
  container.addEventListener('dragend', () => {
    dragState = null;
    clearDragMarks();
    if (renderPending) renderStampList();
  });

  // 一覧の中へ落とす＝並び替え（配信者だけ）
  container.addEventListener('dragover', (e) => {
    const thumb = e.target.closest('.stamp-thumb');
    if (!thumb || !dragState || !canReorderStamps()) return;
    e.preventDefault();
    container.querySelectorAll('.insert-before').forEach(x => x !== thumb && x.classList.remove('insert-before'));
    thumb.classList.add('insert-before');
  });
  container.addEventListener('drop', (e) => {
    const thumb = e.target.closest('.stamp-thumb');
    if (!thumb || !dragState || !canReorderStamps()) return;
    e.preventDefault();
    const { urls } = dragState;
    if (urls.includes(thumb.dataset.url)) return;
    reorderStamps(urls, thumb.dataset.url);
    dragState = null;
    clearDragMarks();
    renderStampList();
  });
}

function renderKeepingScroll() {
  const browser = document.getElementById('stampList')?.closest('.su-stamp-browser');
  let page = browser?.parentElement;
  while (page && !(/auto|scroll/.test(getComputedStyle(page).overflowY) && page.scrollHeight > page.clientHeight)) {
    page = page.parentElement;
  }
  page = page || document.scrollingElement;
  const top = page?.scrollTop ?? 0;
  if (browser) browser.style.minHeight = '';
  renderStampList();
  if (!browser || !page) return;
  const missing = top + page.clientHeight - page.scrollHeight;
  if (missing > 0) browser.style.minHeight = `${Math.ceil(browser.getBoundingClientRect().height + missing)}px`;
  page.scrollTop = top;
}

function renderStampResultsFromTop() {
  if (!document.body.hasAttribute('data-stamp-workspace')) {
    renderKeepingScroll();
    return;
  }
  renderStampList();
  const results = document.getElementById('stampResultsScroll');
  if (results) results.scrollTop = 0;
  stampListWindow?.schedule();
}

function bindTabEvents(tabs) {
  if (tabs.dataset.suBound) return;
  tabs.dataset.suBound = '1';
  tabs.addEventListener('click', (e) => {
    if (e.target.closest('.su-tab-input')) return;
    const tab = e.target.closest('.su-tab');
    if (!tab || tab.disabled) return;
    if (tab.dataset.add) {
      creatingCategory = { urls: [], box: null };
      renderCategoryFilterButtons();
      return;
    }
    currentCategoryFilter = tab.dataset.filter || ALL;
    currentPage = 1;
    const fromList = tabs.id === 'stampTagsList';
    renderStampResultsFromTop();
    if (!fromList) {
      document.querySelector('#stampCategoryFilterButtons [aria-selected="true"]')?.focus({ preventScroll:true });
    } else {
      tab.focus({ preventScroll:true });
    }
  });
  tabs.addEventListener('dragover', (e) => {
    const tab = e.target.closest('.su-tab');
    if (!tab || !dragState || tab.dataset.filter === ALL || tab.disabled) return;
    e.preventDefault();
    tabs.querySelectorAll('.drop-over').forEach(x => x !== tab && x.classList.remove('drop-over'));
    tab.classList.add('drop-over');
  });
  tabs.addEventListener('dragleave', (e) => {
    const tab = e.target.closest('.su-tab');
    if (tab && !tab.contains(e.relatedTarget)) tab.classList.remove('drop-over');
  });
  tabs.addEventListener('drop', (e) => {
    const tab = e.target.closest('.su-tab');
    if (!tab || !dragState) return;
    e.preventDefault();
    const { urls, from } = dragState;
    dragState = null;
    clearDragMarks();
    if (tab.dataset.add) {
      if (!checkBatch(urls)) return;
      creatingCategory = { urls, box: null };
      renderStampList();
      showStampToast('名前を入れると、作って入れます');
      return;
    }
    dropOnCategory(urls, from, tab.dataset.filter);
    if (renderPending) renderStampList();
  });
}

function bindPagerEvents(pager) {
  if (pager.dataset.suBound) return;
  pager.dataset.suBound = '1';
  pager.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-page]');
    if (!b || b.disabled) return;
    currentPage = Number(b.dataset.page);
    if (!document.body.hasAttribute('data-stamp-workspace')) {
      document.querySelector('#stampUi .su-stamp-browser').style.minHeight = '';
      renderStampList();
      document.getElementById('stampCategoryFilterButtons')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    renderStampResultsFromTop();
    pager.querySelector('[aria-pressed="true"]')?.focus({ preventScroll:true });
  });
  // ページ番号へ落とす＝そのページの先頭へ並び替え（配信者だけ）
  pager.addEventListener('dragover', (e) => {
    const b = e.target.closest('button[data-number]');
    if (!b || !dragState || !canReorderStamps()) return;
    e.preventDefault();
    pager.querySelectorAll('.drop-over').forEach(x => x !== b && x.classList.remove('drop-over'));
    b.classList.add('drop-over');
  });
  pager.addEventListener('dragleave', (e) => {
    const b = e.target.closest('button[data-number]');
    if (b && !b.contains(e.relatedTarget)) b.classList.remove('drop-over');
  });
  pager.addEventListener('drop', (e) => {
    const b = e.target.closest('button[data-number]');
    if (!b || !dragState || !canReorderStamps()) return;
    e.preventDefault();
    const { urls } = dragState;
    dragState = null;
    clearDragMarks();
    reorderToPage(urls, Number(b.dataset.page));
    renderStampList();
  });
}



// ==============================
// スタンプサイズ調整UI
// ==============================

export function initStampSizeControls() {
  const baseSizeSlider = document.getElementById('stampBaseSizeSlider');
  const baseSizeLabel = document.getElementById('stampBaseSizeLabel');
  const baseSizeDisplay = document.getElementById('stampBaseSizeDisplay');
  const previewSizeRadios = document.querySelectorAll('input[name="stampPreviewSizeOption"]');

  // 表示倍率は廃止し、常に 100% として扱う
  appPrefs.setItem('otsumamiStampScale', '100');
  if (window.electronAPI && typeof window.electronAPI.setStampScale === 'function') {
    window.electronAPI.setStampScale(1);
  }

  const updateBaseSizeLabel = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    if (baseSizeLabel) baseSizeLabel.textContent = `${Math.round(num)}`;
    if (baseSizeDisplay) baseSizeDisplay.textContent = `${Math.round(num)}px`;
  };

  if (baseSizeSlider) {
    const savedBaseSize = appPrefs.getItem('otsumamiStampBaseSize');
    if (savedBaseSize !== null) {
      baseSizeSlider.value = savedBaseSize;
    }
    updateBaseSizeLabel(baseSizeSlider.value);

    baseSizeSlider.addEventListener('input', () => {
      const raw = Number(baseSizeSlider.value);
      if (!Number.isFinite(raw)) return;
      updateBaseSizeLabel(raw);
      appPrefs.setItem('otsumamiStampBaseSize', raw);
    });
  }

  const applyPreviewSize = (value) => {
    const size = Number(value);
    if (!Number.isFinite(size)) return;
    appPrefs.setItem('otsumamiStampPreviewSize', size);
    document.documentElement.style.setProperty('--stamp-preview-size', `${size}px`);
    stampListWindow?.schedule();
  };

  if (previewSizeRadios.length > 0) {
    let savedPreviewSize = appPrefs.getItem('otsumamiStampPreviewSize') || '64';
    if (savedPreviewSize === '112') {
      savedPreviewSize = '128';
      appPrefs.setItem('otsumamiStampPreviewSize', '128');
    }

    let hasMatched = false;
    previewSizeRadios.forEach((radio) => {
      if (radio.value === savedPreviewSize) {
        radio.checked = true;
        hasMatched = true;
      }

      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        applyPreviewSize(radio.value);
      });
    });

    if (!hasMatched) {
      const fallback = previewSizeRadios[1] || previewSizeRadios[0];
      if (fallback) {
        fallback.checked = true;
        applyPreviewSize(fallback.value);
      }
    } else {
      applyPreviewSize(savedPreviewSize);
    }
  } else {
    applyPreviewSizeFromStorage();
  }
}

// ==============================
// スタンプ送信（ホスト/ビューアで挙動分岐）
// ==============================

function sendStampToOverlayOrHost(url) {
  const normalizeFilenameForSend = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
    if (!/^https?:\/\//i.test(rawUrl)) return rawUrl;

    try {
      const parsed = new URL(rawUrl);
      // サーバ管理スタンプは pathname を送る（使用履歴更新と整合）
      if (parsed.pathname.startsWith('/stamps/')) {
        return `${parsed.pathname}${parsed.search || ''}`;
      }
    } catch (error) {
      // URL解析失敗時はそのまま送る
    }
    return rawUrl;
  };

  const sendUrl = normalizeFilenameForSend(url);

  // ロール情報は websocket.js 側でセットしている
  const currentRole = window.otsumamiRole || (window.isHost ? 'host' : 'viewer');

  // ---- ホスト側：ローカルのオーバーレイにだけ表示 ----
  if (currentRole === 'host') {
    if (
      !window.electronAPI ||
      typeof window.electronAPI.sendStamp !== 'function'
    ) {
      console.warn(
        '[Stamps] ホストですが electronAPI.sendStamp が利用できません'
      );
      return;
    }

    window.electronAPI.sendStamp({ filename: sendUrl });


    // ★ ホストが押しても一覧の順番は変えない。最近欄だけ更新。
    updateRecentStamps(url);

    // オーバーレイへは再送せず、サーバーに使用履歴だけ保存する。
    const ws = window.otsumamiWs;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'stamp-usage',
        payload: { filename: sendUrl }
      }));
    }
    return;
  }

  // ---- ビューア側：WebSocket 経由でホストへ投げる ----
  const ws = window.otsumamiWs;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    console.warn('[Stamps] WebSocket未接続のためスタンプを送信できません');

    if (window.alertWithFocus) {
      window.alertWithFocus('スタンプを送るには、配信者に接続している必要があります');
    } else {
      alert('スタンプを送るには、配信者に接続している必要があります');
    }
    return;
  }

  ws.send(
    JSON.stringify({
      type: 'stamp',
      payload: {
        filename: sendUrl
      }
    })
  );


  // ★ ビューア側も送信成功時に最近欄だけ更新
  updateRecentStamps(url);
}

// ==============================
// 初期化
// ==============================

function initStampDom() {
  if (window.otsumamiStampDomInitialized) return;

  const stampList = document.getElementById('stampList');
  if (!stampList) {
    return;
  }

  applyPreviewSizeFromStorage();
  renderRecentStamps();
  renderStampList();
  initStampSizeControls();
  if (document.body.hasAttribute('data-stamp-workspace')) {
    document.getElementById('stampUi').prepend(document.getElementById('stampTagsPanel'));
    const controls = document.querySelector('#stampUi .su-stamp-controls');
    const quickbar = document.querySelector('#stampQuickFrame .su-stamp-quickbar');
    quickbar.after(document.getElementById('stampUploadPanel'));
    controls.append(document.getElementById('stampRecentPanel'));
  } else {
    document.getElementById('stampResultsScroll').removeAttribute('tabindex');
  }

  window.otsumamiStampDomInitialized = true;
  console.log('[Stamps] initialized');
}

document.addEventListener('DOMContentLoaded', () => {
  initStampDom();
});

// ★ タブ動的読み込み対応：関数をグローバル公開
window.otsumamiStamp = window.otsumamiStamp || {};
window.otsumamiStamp.renderStampList = renderStampList;
window.otsumamiStamp.renderRecentStamps = renderRecentStamps;
window.otsumamiStamp.applyStampUsage = applyStampUsage;
window.otsumamiStamp.initStampDom = initStampDom;
window.otsumamiStamp.applyStaticThumbnailPreviewSetting = applyStaticThumbnailPreviewSetting;
window.otsumamiStamp.isStaticThumbnailPreviewEnabled = isStaticThumbnailPreviewEnabled;
window.otsumamiStamp.applyThumbnailHoverZoomSetting = applyThumbnailHoverZoomSetting;
window.otsumamiStamp.isThumbnailHoverZoomEnabled = isThumbnailHoverZoomEnabled;
window.otsumamiStamp.updateCategories = updateCategories;
window.otsumamiStamp.renderCategoryFilterButtons = renderCategoryFilterButtons;
window.otsumamiStamp.renderCategorySelectOptions = renderCategorySelectOptions;
window.otsumamiStamp.renderCategoryListForHost = renderCategoryListForHost;

Object.defineProperty(window.otsumamiStamp, 'CATEGORY_MAP', {
  get() { return CATEGORY_MAP; },
  enumerable: true
});

window.otsumamiStamp.renderCategoryUI = renderCategoryUI;
window.otsumamiStamp.setSorting = setSorting;
window.otsumamiStamp.isSorting = isSorting;
window.otsumamiStamp.getSelectedStampUrls = getSelectedStampUrls;
window.otsumamiStamp.clearStampSelection = clearStampSelection;
window.otsumamiStamp.selectCurrentPage = selectCurrentPage;
window.otsumamiStamp.createCategory = createCategory;
window.otsumamiStamp.deleteCategoryById = deleteCategoryById;
window.otsumamiStamp.checkCategoryBatch = checkBatch;
window.otsumamiStamp.canCreateCategory = canCreateCategory;
window.otsumamiStamp.canDeleteCategory = canDeleteCategory;
window.otsumamiStamp.showStampToast = showStampToast;
window.otsumamiStamp.renderCategoryHistory = renderCategoryHistory;

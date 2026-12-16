// レス一覧の描画、被参照数・ID の色付け、古いレスの表示の片付け。
import { tokenizeBody, splitDateTime, authorClass, countableId, refLevel, idLevel } from './res-format.js';
import { el } from './dom.js';

export function createResponseList({ store, getList, getThread, getCurrentNumber, onClear, onComments, onHidePopup }) {
  const commentEls = new Map();
  const refCounts = new Map();
  const idEls = new Map();

  function renderComment(res) {
    const node = el('div', res.deleted ? 'comment deleted' : 'comment');
    node.dataset.n = res.number;
    const meta = el('span', 'meta');
    // 板全体の Fast では、元スレでのレス番号と元スレへのリンクを出す
    const number = el('button', 'field number', `${res.sourceNumber ?? res.number}:`);
    number.type = 'button';
    number.title = 'このレスを読み上げる';
    number.setAttribute('aria-label', `${res.sourceNumber ?? res.number}番のレスを読み上げる`);
    if (res.sourceUrl) {
      const source = el('a', 'source-thread', res.sourceTitle || 'スレ');
      source.href = res.sourceUrl;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      source.dataset.href = res.sourceUrl;
      source.title = `${res.sourceTitle}\n${res.sourceUrl}`;
      meta.appendChild(source);
    }
    const author = el('span', `field author ${authorClass(res.mail)}`.trim(), res.name);
    if (res.mail) author.title = res.mail;
    const { date, time } = splitDateTime(res.date);
    meta.append(number, author, el('span', 'field date', date), el('span', 'field time', time));
    const identity = el('span', 'field identity', res.id ? `ID:${res.id}` : '');
    if (countableId(res.id)) {
      identity.dataset.id = `${res.sourceUrl || ''}|${res.id}`;
      identity.appendChild(el('span', 'count'));
    }
    meta.appendChild(identity);

    const body = el('span', 'body');
    for (const token of tokenizeBody(res.body)) {
      if (token.type === 'text') {
        body.append(token.text);
      } else if (token.type === 'url') {
        const a = el('a', '', token.text);
        a.href = token.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.dataset.href = token.href;
        a.title = token.href;
        body.appendChild(a);
      } else if (res.sourceUrl) {
        body.append(token.text); // 板全体では、どのスレの番号か分からないのでリンクにしない
      } else {
        const a = el('a', 'reply', token.text);
        a.href = '#';
        a.dataset.from = token.from;
        a.dataset.to = token.to;
        body.appendChild(a);
      }
    }
    node.append(meta, body);
    return node;
  }

  function countComment(node, dirtyRefs, dirtyIds) {
    for (const a of node.querySelectorAll('a.reply')) {
      const n = Number(a.dataset.from);
      refCounts.set(n, (refCounts.get(n) || 0) + 1);
      dirtyRefs.add(n);
    }
    const identity = node.querySelector('.identity[data-id]');
    if (identity) {
      const id = identity.dataset.id;
      if (!idEls.has(id)) idEls.set(id, []);
      idEls.get(id).push(identity);
      dirtyIds.add(id);
    }
  }

  function paint(dirtyRefs, dirtyIds) {
    for (const n of dirtyRefs) {
      const number = commentEls.get(n)?.querySelector('.number');
      if (number) number.className = `field number ${refLevel(refCounts.get(n) || 0)}`.trim();
    }
    for (const id of dirtyIds) {
      const list = idEls.get(id) || [];
      const level = idLevel(list.length);
      for (const identity of list) {
        identity.className = `field identity ${level}`.trim();
        identity.querySelector('.count').textContent = `(${list.length})`;
      }
    }
  }

  function clearList() {
    onHidePopup();
    commentEls.clear();
    store.clear();
    refCounts.clear();
    idEls.clear();
    onClear();
    getList().replaceChildren();
    onComments([]);
  }

  /** レスをまとめて追加する（数千件でも1回の描画で済むように） */
  function appendResponses(incoming) {
    // Fast と HTTP の両方から同じレスが来ても1回だけ出す
    const responses = store.add(incoming);
    if (!responses.length) return;
    const list = getList();
    const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 30;
    const fragment = document.createDocumentFragment();
    const dirtyRefs = new Set();
    const dirtyIds = new Set();
    const added = [];
    for (const res of responses) {
      const node = renderComment(res);
      commentEls.set(res.number, node);
      added.push(node);
      fragment.appendChild(node);
    }
    for (const node of added) countComment(node, dirtyRefs, dirtyIds);
    list.querySelector('.rv-empty')?.remove();
    list.appendChild(fragment);
    // 先に参照されていたレスが届いたら、その番号にも色を付ける
    for (const res of responses) if (refCounts.has(res.number)) dirtyRefs.add(res.number);
    paint(dirtyRefs, dirtyIds);
    if (getThread()?.feed) trimFeed();
    onComments([...store.byNumber.values()].slice(-50));
    if (atBottom) list.scrollTop = list.scrollHeight;
  }

  /** 板全体の Fast は終わりがないので、読み終えた古いコメントから減らす（未読は残す） */
  function trimFeed() {
    const cut = store.removable(getCurrentNumber());
    for (const n of cut) {
      const node = commentEls.get(n);
      const identity = node.querySelector('.identity[data-id]');
      if (identity) {
        const list = idEls.get(identity.dataset.id)?.filter((e) => e !== identity);
        if (list?.length) idEls.set(identity.dataset.id, list);
        else idEls.delete(identity.dataset.id);
      }
      node.remove();
      commentEls.delete(n);
      store.remove(n);
    }
  }

  function showEmpty(message) {
    clearList();
    const box = el('div', 'rv-empty');
    for (const [i, line] of message.split('\n').entries()) {
      if (i) box.appendChild(el('br'));
      box.append(line);
    }
    getList().appendChild(box);
  }

  return { commentEls, clearList, appendResponses, showEmpty };
}

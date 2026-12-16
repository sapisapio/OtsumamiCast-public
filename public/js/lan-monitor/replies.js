import { tokenizeBody, splitDateTime } from '../res-viewer/res-format.js';

const element = (tag, cls, value) => {
  const result = document.createElement(tag); result.className = cls;
  if (value !== undefined) result.textContent = value; return result;
};
function safeLink(value, label) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return document.createTextNode(label);
    const a = element('a', '', label); a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a;
  } catch { return document.createTextNode(label); }
}

export function createRepliesView(root, latestButton, title) {
  let following = true, unread = 0, revision = -1, threadUrl = null, rows = new Map(), lastNumber = 0;
  const updateButton = () => {
    latestButton.disabled = following;
    latestButton.textContent = unread ? `最新へ（新着 ${unread}件）` : '最新へ';
  };
  root.addEventListener('scroll', () => {
    following = root.scrollHeight - root.scrollTop - root.clientHeight < 40;
    if (following) unread = 0;
    updateButton();
  }, { passive: true });
  latestButton.addEventListener('click', () => { following = true; unread = 0; root.scrollTop = root.scrollHeight; updateButton(); });
  return {
    update(data) {
      if (revision === data.revision) return;
      revision = data.revision;
      const changedThread = threadUrl !== (data.info?.url || null);
      // スクロール通知が遅れる端末でも、更新直前の実際の位置を優先する。
      if (!changedThread && rows.size) following = root.scrollHeight - root.scrollTop - root.clientHeight < 40;
      if (changedThread) { following = true; unread = 0; rows.clear(); lastNumber = 0; }
      threadUrl = data.info?.url || null;
      title.textContent = data.info?.title || '新着レス';
      title.title = title.textContent;
      const anchor = [...rows.values()].map((row) => row.node).find((node) => node.getBoundingClientRect().bottom > root.getBoundingClientRect().top);
      const offset = anchor?.getBoundingClientRect().top;
      const next = new Map(), fragment = document.createDocumentFragment();
      for (const res of data.responses || []) {
        let row = rows.get(res.number);
        const signature = JSON.stringify(res);
        if (!row || row.signature !== signature) {
          const node = element('article', 'phone-reply'); node.dataset.number = String(res.number);
          const meta = element('header', 'phone-reply-meta');
          meta.append(element('b', '', String(res.sourceNumber || res.number)), element('span', '', res.name || '名無しさん'),
            element('time', '', splitDateTime(res.date).time));
          if (res.sourceUrl) meta.appendChild(safeLink(res.sourceUrl, res.sourceTitle || '元のスレ'));
          const body = element('div', 'phone-reply-body');
          for (const token of tokenizeBody(res.body)) body.append(token.type === 'url' ? safeLink(token.href, token.text) : document.createTextNode(token.text));
          node.append(meta, body); row = { node, signature };
        }
        row.node.classList.toggle('phone-current', res.number === data.currentNumber);
        next.set(res.number, row); fragment.appendChild(row.node);
      }
      const maximum = Math.max(0, ...(data.responses || []).map((res) => res.number));
      if (!following) unread += (data.responses || []).filter((res) => res.number > lastNumber).length;
      lastNumber = maximum;
      rows = next;
      if (!rows.size) fragment.appendChild(element('p', 'phone-empty', data.info ? '新しいレスを待っています' : 'PCでスレッドを開くと、ここにレスが表示されます'));
      root.replaceChildren(fragment);
      if (following) root.scrollTop = root.scrollHeight;
      else if (anchor?.isConnected) root.scrollTop += anchor.getBoundingClientRect().top - offset;
      updateButton();
    },
    resize() { if (following) root.scrollTop = root.scrollHeight; }
  };
}

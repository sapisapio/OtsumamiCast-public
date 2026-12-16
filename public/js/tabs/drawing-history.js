import { addAppStamp } from '../stamps-app.js';

export function initDrawingHistory(api) {
  const node = id => document.getElementById(id);
  const capture = node('drawingCapture');
  const list = node('drawingHistoryList');
  const preview = node('drawingHistoryPreview');
  const action = node('drawingHistoryAction');
  const folder = node('drawingHistoryFolder');
  const status = node('drawingHistoryStatus');
  const tabs = [...document.querySelectorAll('[data-drawing-history]')];
  const cache = new Map();
  let type = 'shared';
  let selected = null;
  let revision = 0;
  let canCapture = false;
  let capturing = false;
  let saving = false;
  let refreshTimer;
  let preferred;

  const announce = text => { status.textContent = text; };
  const error = err => announce(String(err?.message || err));
  const date = new Intl.DateTimeFormat('ja-JP', { dateStyle:'short', timeStyle:'short' });
  function dataUrl(data) {
    if (data.png) return 'data:image/png;base64,' + data.png;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    DrawingBoard.paint(canvas, data.strokes);
    return canvas.toDataURL('image/png');
  }

  const sample = (kind, id) => {
    if (!cache.has(id)) {
      cache.set(id, api.preview(kind, id).then(dataUrl).catch(err => { cache.delete(id); throw err; }));
    }
    return cache.get(id);
  };

  function picture(url) {
    const image = document.createElement('img');
    image.src = url;
    image.alt = '';
    return image;
  }

  const observer = new IntersectionObserver(items => {
    for (const item of items) {
      if (!item.isIntersecting) continue;
      const tile = item.target;
      observer.unobserve(tile);
      sample(tile.dataset.kind, tile.dataset.id).then(data => {
        if (tile.isConnected) tile.querySelector('.drawing-history-thumb').append(picture(data));
      }).catch(() => {});
    }
  }, { root:list });

  async function select(id) {
    selected = id;
    const kind = type;
    preview.replaceChildren();
    action.disabled = true;
    for (const tile of list.children) tile.setAttribute('aria-pressed', String(tile.dataset.id === id));
    if (!id) return;
    try {
      const data = await sample(kind, id);
      if (selected !== id || type !== kind) return;
      preview.replaceChildren(picture(data));
      action.disabled = saving;
    } catch (err) {
      if (selected === id && type === kind) error(err);
    }
  }

  async function refresh() {
    const seen = ++revision;
    const kind = type;
    try {
      const entries = await api.list(kind);
      if (revision !== seen) return;
      observer.disconnect();
      const ids = new Set(entries.map(entry => entry.id));
      for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
      const first = list.scrollLeft;
      list.replaceChildren();
      for (const { id, time } of entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'drawing-history-item';
        button.dataset.id = id;
        button.dataset.kind = kind;
        const thumbnail = document.createElement('span');
        thumbnail.className = 'drawing-history-thumb';
        const label = document.createElement('span');
        label.textContent = date.format(time);
        button.append(thumbnail, label);
        button.addEventListener('click', () => select(id));
        list.append(button);
        observer.observe(button);
      }
      list.scrollLeft = first;
      node('drawingHistoryEmpty').hidden = entries.length > 0;
      const next = ids.has(preferred) ? preferred : (ids.has(selected) ? selected : entries[0]?.id);
      preferred = null;
      await select(next);
    } catch (err) { if (revision === seen) error(err); }
  }

  for (const tab of tabs) tab.addEventListener('click', () => {
    type = tab.dataset.drawingHistory;
    selected = null;
    list.scrollLeft = 0;
    preview.replaceChildren();
    action.disabled = true;
    action.textContent = type === 'shared' ? 'PNGで保存' : 'スタンプに登録';
    folder.hidden = type !== 'shared';
    for (const button of tabs) button.setAttribute('aria-pressed', String(button === tab));
    announce('');
    refresh();
  });

  function updateCapture() { capture.disabled = capturing || !canCapture; }
  capture.addEventListener('click', async () => {
    capturing = true;
    updateCapture();
    try {
      const result = await api.capture();
      if (result.status === 'blank') { announce('まだ保存する絵がありません。'); return; }
      preferred = result.id;
      tabs[0].click();
      node('drawingHistory').scrollIntoView({ block:'nearest' });
      announce(result.status === 'saved' ? '共有の絵を仮保存しました。' : 'この絵は仮保存済みです。');
    } catch (err) { error(err); }
    finally { capturing = false; updateCapture(); }
  });

  action.addEventListener('click', async () => {
    if (!selected || saving) return;
    const id = selected, kind = type;
    saving = true;
    action.disabled = true;
    try {
      if (kind === 'shared') {
        await api.save(id);
        announce('PNGで保存しました。');
      } else {
        const fileData = await sample(kind, id);
        if (await addAppStamp('file', { filename:'お絵かきスタンプ.png', fileData }))
          announce('スタンプ一覧に登録しました。');
      }
    } catch (err) { error(err); }
    finally {
      saving = false;
      action.disabled = !preview.firstChild;
    }
  });

  folder.addEventListener('click', () => api.openFolder().catch(error));
  const off = api.onHistoryChanged(notice => {
    if (notice === 'error') { announce('お絵かきの仮保存に失敗しました。'); return; }
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 150);
  });
  window.addEventListener('pagehide', () => {
    off();
    observer.disconnect();
    clearTimeout(refreshTimer);
  }, { once:true });
  refresh();
  return (value) => { canCapture = value; updateCapture(); };
}

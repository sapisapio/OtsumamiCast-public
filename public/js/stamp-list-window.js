const LIST_GAP = 6;
const EXTRA_ROWS = 2;

// 全件表示のスクロール幅を先に確保し、見える行の前後だけサムネイルを作る。
export function createStampListWindow(container, makeThumb, clearPreviews) {
  const results = document.getElementById('stampResultsScroll');
  const scrollArea = document.body.hasAttribute('data-stamp-workspace')
    ? results
    : document.getElementById('tabArea');
  const rows = document.createElement('div');
  rows.className = 'su-windowed-stamps';
  let urls = [];
  const rendered = new Map();
  let previous = '';
  let frame = 0;

  function render() {
    frame = 0;
    const rect = container.getBoundingClientRect();
    const size = Number.parseFloat(getComputedStyle(container).getPropertyValue('--stamp-preview-size'));
    if (!rect.width || !Number.isFinite(size) || size < 1) return;
    const pitch = size + LIST_GAP;
    const columns = Math.max(1, Math.floor((rect.width + LIST_GAP) / pitch));
    const totalRows = Math.ceil(urls.length / columns);
    const viewport = scrollArea?.getBoundingClientRect();
    const top = Math.max(0, viewport?.top ?? 0);
    const bottom = Math.min(innerHeight, viewport?.bottom ?? innerHeight);
    const first = Math.min(totalRows, Math.max(0, Math.floor((top - rect.top) / pitch) - EXTRA_ROWS));
    const last = Math.max(first, Math.min(totalRows, Math.ceil((bottom - rect.top) / pitch) + EXTRA_ROWS));
    const height = Math.max(0, totalRows * pitch - LIST_GAP);
    const next = `${size}:${columns}:${first}:${last}`;
    if (next === previous) return;
    previous = next;
    container.style.height = `${height}px`;
    rows.style.top = `${first * pitch}px`;
    const visible = urls.slice(first * columns, last * columns);
    const wanted = new Set(visible);
    for (const [url, thumb] of rendered) {
      if (wanted.has(url)) continue;
      clearPreviews(thumb);
      thumb.remove();
      rendered.delete(url);
    }
    let position = rows.firstElementChild;
    for (const url of visible) {
      let thumb = rendered.get(url);
      if (!thumb) {
        thumb = makeThumb(url);
        rendered.set(url, thumb);
      }
      if (thumb === position) position = position.nextElementSibling;
      else rows.insertBefore(thumb, position);
    }
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(container);
  scrollArea?.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  container.classList.add('su-windowed-list');
  container.append(rows);

  return {
    setItems(items) {
      urls = items;
      previous = '';
      clearPreviews(rows);
      rendered.clear();
      if (frame) cancelAnimationFrame(frame);
      render();
    },
    schedule,
    destroy() {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      scrollArea?.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      clearPreviews(rows);
      rows.remove();
      container.classList.remove('su-windowed-list');
      container.style.removeProperty('height');
    },
  };
}

// 案内タブ（リスナーの画面だけ）。中身は guide-tab.html の文章とリンク。
// 紹介画像は押すと画面いっぱいに広げ、もう一度押すか Esc で閉じる
export function initGuideTab() {
  document.querySelectorAll('#tab-guide [data-guide-zoom]').forEach((button) => {
    button.addEventListener('click', () => openZoom(button.querySelector('img')));
  });
}

function openZoom(source) {
  if (!source) return;
  const overlay = document.createElement('div');
  overlay.className = 'guide-zoom';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', source.alt || '画像の拡大');
  overlay.tabIndex = -1;
  const image = document.createElement('img');
  image.src = source.src;
  image.alt = source.alt;
  overlay.append(image);

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  overlay.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  overlay.focus();
}

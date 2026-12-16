(() => {
  const panel = document.getElementById('drumDrawOverlay');
  const api = window.electronAPI?.drumDraw;
  if (!panel || !api) return;
  const view = CoveredDrawView.create(panel);
  let revision = -1;
  let measured = '';
  let frame = 0;

  function measure() {
    const wrapper = panel.parentElement;
    const parent = wrapper.parentElement;
    const gap = 12;
    const scale = Number.parseFloat(getComputedStyle(panel).zoom) || 1;
    let height = innerHeight - gap * 2;
    if (!panel.hidden && (parent?.classList.contains('reply-games-corner') || parent?.id === 'replyGamesOverlay')) {
      const rect = wrapper.getBoundingClientRect();
      const above = parent.dataset.corner?.startsWith('bottom') ? innerHeight - rect.bottom : rect.top;
      height = innerHeight - gap - Math.max(gap, above);
    }
    const width = Math.max(110, Math.floor((innerWidth - gap * 2) / scale) - 16);
    height = Math.max(80, Math.floor(height / scale));
    panel.style.setProperty('--covered-draw-width', `${Math.min(360, width)}px`);
    const signature = `${width}x${height}`;
    if (signature === measured) return;
    measured = signature;
    api.resize(width, height).catch(() => { if (measured === signature) measured = ''; });
  }

  function scheduleMeasure() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
  }
  function render(state) {
    if (!state || state.revision < revision) return;
    revision = state.revision;
    view.render(state.round);
    scheduleMeasure();
  }
  const observer = new ResizeObserver(scheduleMeasure);
  for (const item of [panel, document.getElementById('replyGamesOverlay')]) if (item) observer.observe(item);
  window.addEventListener('resize', scheduleMeasure);
  const off = api.onChanged(render);
  const offLayout = window.electronAPI.overlayGames?.onChanged(scheduleMeasure);
  api.getState().then(render).catch(() => {});
  window.addEventListener('pagehide', () => { off(); offLayout?.(); observer.disconnect(); cancelAnimationFrame(frame); }, { once:true });
})();

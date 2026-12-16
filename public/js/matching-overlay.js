(() => {
  const panel = document.getElementById('matchingOverlay');
  const api = window.electronAPI?.matching;
  if (!panel || !api) return;
  const view = MatchingView.create(panel, null, { compact:true });
  const off = api.onChanged(view.render);
  api.getState().then(view.render).catch(() => {});
  window.addEventListener('pagehide', off, { once: true });
})();

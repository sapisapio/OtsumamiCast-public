(() => {
  const panel = document.getElementById('matchingPanel');
  if (!panel) return;
  let connection;
  const send = (action, id, name) => {
    const ws = window.state?.ws;
    if (ws?.readyState === 1 && ws.bufferedAmount < 65536) ws.send(JSON.stringify({ type: 'matching', action, id, name }));
  };
  const view = MatchingView.create(panel, send);
  window.addEventListener('websocket-message', ({ detail }) => {
    if (detail?.type === 'matching') view.render(detail.state);
  });
  const timer = setInterval(() => {
    const ws = window.state?.ws;
    if (ws?.readyState !== 1) { if (connection) view.reset(); connection = null; return; }
    if (connection !== ws) { connection = ws; send('state'); }
  }, 500);
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
})();

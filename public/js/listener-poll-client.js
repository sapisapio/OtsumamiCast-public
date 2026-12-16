// 投票だけの接続を使い、配信者が配信を始めていない時間も受け付ける。
(() => {
  const panel = document.getElementById('listenerPollPanel');
  if (!panel) return;
  let socket, retry, stopped = false;
  const address = new URL(location.origin);
  address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  function send(message) {
    if (socket?.readyState === 1 && socket.bufferedAmount < 65536) socket.send(JSON.stringify({ type: 'listener-poll', ...message }));
  }
  const view = ListenerPollView.create(panel, { onVote: (pollId, option) => send({ action: 'vote', pollId, option }) });
  function connect() {
    if (stopped) return;
    socket = new WebSocket(address);
    socket.addEventListener('open', () => send({ action: 'state' }));
    socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'banned') { stopped = true; socket.close(); }
      if (message.type === 'listener-poll') view.render(message.state);
    });
    socket.addEventListener('close', () => {
      view.reset();
      if (!stopped) retry = setTimeout(connect, 5000);
    });
  }
  const refresh = setInterval(() => send({ action: 'state' }), 30000);
  window.addEventListener('pagehide', () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(refresh);
    socket?.close();
  }, { once: true });
  connect();
})();

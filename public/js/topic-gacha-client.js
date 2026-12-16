// リスナーに現在の話題を表示し、受付中だけ投稿欄を開く。
(function () {
  const panel = document.getElementById('topicGachaPanel');
  if (!panel) return;
  const form = document.getElementById('talkDeckSubmission');
  const input = document.getElementById('talkDeckText');
  const submit = document.getElementById('talkDeckSend');
  const status = document.getElementById('talkDeckResult');
  const view = TopicGachaView.create(panel);
  let socket = null;
  let last = 0;
  let pendingSocket = null;
  let pendingText = '';
  let timerId = null;
  let revision = -1;

  function finish(message, ok = false) {
    clearTimeout(timerId);
    pendingSocket = null;
    if (ok && input.value.trim() === pendingText) input.value = '';
    pendingText = '';
    status.textContent = message;
    submit.disabled = false;
  }

  window.addEventListener('websocket-message', event => {
    const message = event.detail;
    if (message?.type === 'topic-gacha') {
      const state = message.state;
      if (!state || state.revision < revision) return;
      revision = state.revision;
      view.render(state);
      form.hidden = !state.accepting;
    } else if (message?.type === 'topic-gacha-result' && pendingSocket && pendingSocket === window.state?.ws) {
      finish(message.message, message.ok);
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const ws = window.state?.ws;
    const text = input.value.trim();
    if (form.hidden || pendingSocket) return;
    if (!text || [...text].length > 60) {
      status.textContent = '話題は1〜60文字で入力してください';
      return;
    }
    if (ws?.readyState !== 1 || ws.bufferedAmount >= 65536) {
      status.textContent = '接続を確認してから送ってください';
      return;
    }
    pendingSocket = ws;
    pendingText = text;
    submit.disabled = true;
    status.textContent = '';
    ws.send(JSON.stringify({ type: 'topic-gacha', action: 'submit', text }));
    timerId = setTimeout(() => finish('送信結果を確認できませんでした'), 8000);
  });

  const timer = setInterval(() => {
    const ws = window.state?.ws;
    if (pendingSocket && (ws !== pendingSocket || ws.readyState !== 1)) finish('接続が切れました');
    if (ws?.readyState !== 1) {
      if (socket) view.reset();
      revision = -1;
      form.hidden = true;
      socket = null;
      return;
    }
    if (ws !== socket || Date.now() - last > 30000) {
      if (ws !== socket) revision = -1;
      socket = ws;
      last = Date.now();
      if (ws.bufferedAmount < 65536) ws.send(JSON.stringify({ type: 'topic-gacha', action: 'state' }));
    }
  }, 500);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    clearTimeout(timerId);
  }, { once: true });
})();

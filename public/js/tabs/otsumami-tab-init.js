// 動画タブ：動画リクエスト。本体は順番待ちと設定、リスナーは URL を送って題名を見るだけ。
// リスナーの画面では YouTube を読み込まない（サムネも動画も出さない）。
const CORNER_NAMES = { center: '中央', 'top-left': '左上', 'top-right': '右上', 'bottom-left': '左下', 'bottom-right': '右下' };
const cleanError = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const time = seconds => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, rest = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(number, title, { meta = '', tag = null, button = null, mine = false } = {}) {
  const li = el('li');
  const t = el('span', 'vr-t');
  const titleNode = el('span', 'vr-title');
  if (mine) titleNode.append(el('span', 'vr-mine', 'あなた'));
  titleNode.append(title);
  t.append(titleNode);
  if (meta) t.append(el('span', 'su-cap', meta));
  li.append(el('span', 'vr-n', number === null ? '' : String(number)), t, tag || el('span'), button || el('span'));
  return li;
}

const fromLabel = from => from?.startsWith('bbs') ? `掲示板${from.includes(':') ? ` >>${from.split(':')[1]}` : ''}` : 'リスナー';

function initHost(api) {
  const $ = id => document.getElementById(id);
  $('videoRequestHost').hidden = false;
  const status = $('videoRequestStatus');
  let state = null;

  async function act(action, value) {
    status.textContent = '';
    try { render(await api.action(action, value)); }
    catch (error) { status.textContent = cleanError(error.message); api.getState().then(render).catch(() => {}); }
  }

  function render(next) {
    if (!next || (state && next.revision < state.revision)) return;
    state = next;
    $('videoRequestOff').hidden = next.enabled;
    $('videoRequestAccept').checked = next.accepting;
    $('videoRequestAccept').disabled = !next.enabled;
    $('videoRequestCount').textContent = `順番待ち ${next.queue.length} / ${next.limits.queue}`;
    const current = next.current;
    $('videoRequestNowTitle').textContent = current ? current.title : '流れていません';
    $('videoRequestNowMeta').textContent = !current ? '' : current.state === 'loading' ? '読み込んでいます'
      : `${time(next.progress.position)} / ${time(next.progress.duration)}${next.paused ? '（一時停止中）' : ''}`;
    $('videoRequestSkip').disabled = !current;
    $('videoRequestHostQueue').replaceChildren(...next.queue.map((item, index) => {
      const remove = el('button', 'su-b su-small su-text su-danger', '消す');
      remove.type = 'button';
      remove.addEventListener('click', () => act('remove', item.id));
      return row(index + 1, item.title, { meta: fromLabel(item.from), tag: el('span', 'vr-tag', '待ち'), button: remove });
    }));
    const minutes = $('videoRequestMinutes');
    if (minutes.options.length !== next.limits.minutes.length) minutes.replaceChildren(...next.limits.minutes.map(m => new Option(m === 0 ? '無制限' : `${m}分`, String(m))));
    minutes.value = String(next.maxMinutes);
    $('videoRequestBbs').checked = next.fromBbs;
    $('videoRequestRules').textContent = (!next.hosting ? '受付はホスト開始後に反映されます。' : '') + `順番待ちは${next.limits.queue}件まで、リスナーは1回線1件まで。ライブ配信・埋め込み禁止・読み込めない動画は流しません。表示部の位置・大きさ・音量はインジケーターで変えられます（今は${CORNER_NAMES[next.corner] || next.corner}・${next.size}%）。`;
    $('videoRequestRejected').replaceChildren(...next.rejected.map(item => row(null, item.title, { meta: item.reason, tag: el('span', 'vr-tag vr-ng', '断った') })));
  }

  $('videoRequestAccept').addEventListener('change', event => act('accepting', event.target.checked));
  $('videoRequestSkip').addEventListener('click', () => act('skip'));
  $('videoRequestMinutes').addEventListener('change', event => act('maxMinutes', Number(event.target.value)));
  $('videoRequestBbs').addEventListener('change', event => act('fromBbs', event.target.checked));
  const off = api.onChanged(render);
  const offProgress = api.onProgress(progress => {
    if (!state?.current || progress?.id !== state.current.id) return;
    state = { ...state, progress: { position: progress.position, duration: progress.duration } };
    $('videoRequestNowMeta').textContent = `${time(progress.position)} / ${time(progress.duration)}${state.paused ? '（一時停止中）' : ''}`;
  });
  window.addEventListener('pagehide', () => { off(); offProgress(); }, { once: true });
  return api.getState().then(render);
}

function initViewer() {
  const $ = id => document.getElementById(id);
  $('videoRequestViewer').hidden = false;
  const form = $('videoRequestForm'), input = $('videoRequestUrl'), result = $('videoRequestResult'), sendButton = $('videoRequestSend');
  let state = null;
  let connection = null;
  const send = message => {
    const ws = window.state?.ws;
    if (ws?.readyState !== 1 || ws.bufferedAmount > 65536) return false;
    ws.send(JSON.stringify({ type: 'video-request', ...message }));
    return true;
  };
  const showResult = (text, bad) => { result.textContent = text; result.classList.toggle('vr-bad', !!bad); };

  function render(next) {
    if (!next || (state && next.revision < state.revision)) return;
    state = next;
    $('videoRequestOff').hidden = next.enabled;
    const open = next.enabled && next.accepting;
    input.disabled = sendButton.disabled = !open;
    $('videoRequestViewerRules').textContent = !next.enabled ? '' : open
      ? `${next.maxMinutes ? `${next.maxMinutes}分までの動画、` : '動画の長さは無制限、'}1回線1件まで。ライブ配信は流せません。`
      : '今はリクエストを受け付けていません。';
    $('videoRequestViewerNow').replaceChildren();
    if (next.current) {
      if (next.current.mine) $('videoRequestViewerNow').append(el('span', 'vr-mine', 'あなた'));
      $('videoRequestViewerNow').append(next.current.title);
    } else $('videoRequestViewerNow').textContent = '流れていません';
    $('videoRequestViewerQueueTitle').textContent = `順番待ち（${next.queue.length}）`;
    $('videoRequestViewerQueue').replaceChildren(...next.queue.map((item, index) => {
      let cancel = null;
      if (item.mine) {
        cancel = el('button', 'su-b su-small su-text', '取り消す');
        cancel.type = 'button';
        cancel.addEventListener('click', () => send({ action: 'cancel', id: item.id }));
      }
      return row(index + 1, item.title, { mine: item.mine, button: cancel });
    }));
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const url = input.value.trim();
    if (!url) return;
    if (!send({ action: 'add', url })) return showResult('配信者につながっていません', true);
    sendButton.disabled = true;
    showResult('確かめています…');
  });
  window.addEventListener('websocket-message', ({ detail }) => {
    if (detail?.type === 'video-request') render(detail.state);
    if (detail?.type === 'video-request-result') {
      showResult(detail.message, !detail.ok);
      if (detail.ok) input.value = '';
      sendButton.disabled = !(state?.enabled && state?.accepting);
    }
  });
  // つながった（つなぎ直した）時に今の状態をもらう
  const timer = setInterval(() => {
    const ws = window.state?.ws;
    if (ws?.readyState !== 1) { connection = null; return; }
    if (connection !== ws) { connection = ws; send({ action: 'state' }); }
  }, 500);
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
}

export async function initOtsumamiTab() {
  const api = window.electronAPI?.videoRequest;
  if (api) return initHost(api);
  initViewer();
}

// 話題の抽選と、リスナーから届いた投稿を扱う。
export async function initTopicGacha() {
  const get = id => document.getElementById(id);
  const panel = get('topicGachaHost');
  const api = window.electronAPI?.topicGacha;
  if (!panel || !api) return;
  await import('../topic-gacha-view.js');

  const off = get('topicGachaOff');
  const body = get('topicGachaBody');
  const status = get('topicGachaStatus');
  const categories = get('topicGachaCategories');
  const draw = get('topicGachaDraw');
  const clear = get('topicGachaClear');
  const hide = get('topicGachaHide');
  const restore = get('topicGachaRestore');
  const reset = get('topicGachaResetDrawn');
  const repeats = get('topicGachaAvoidRepeats');
  const onStream = get('topicGachaOnStream');
  const accepting = get('topicGachaAccepting');
  const pendingCount = get('topicGachaPendingCount');
  const noSubmissions = get('topicGachaNoSubmissions');
  const submissionList = get('topicGachaSubmissions');
  const submissionStatus = get('topicGachaSubmissionStatus');
  const rows = new Map();
  const view = TopicGachaView.create(get('topicGachaPreview'), { placeholder: '話題はありません' });
  let state = null;
  let busy = false;
  let ipViewVersion = 0;

  function closeIpViews() {
    ipViewVersion++;
    for (const row of rows.values()) {
      row.ip.textContent = '';
      row.ip.hidden = true;
      row.ipButton.textContent = 'IPを表示';
      row.ipButton.setAttribute('aria-expanded', 'false');
    }
  }

  function submissionButton(label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-small';
    button.textContent = label;
    return button;
  }

  function makeSubmissionRow(entry) {
    const item = document.createElement('li');
    const text = document.createElement('p');
    text.className = 'topic-submission-text';
    text.textContent = entry.text;
    const actions = document.createElement('div');
    actions.className = 'talk-deck-row';
    const use = submissionButton('この話題で話す');
    const discard = submissionButton('消す');
    const ipButton = submissionButton('IPを表示');
    const ip = document.createElement('code');
    ip.id = `topicSubmissionIp-${entry.id}`;
    ip.hidden = true;
    ipButton.setAttribute('aria-controls', ip.id);
    ipButton.setAttribute('aria-expanded', 'false');
    ipButton.addEventListener('click', async () => {
      if (!ip.hidden) {
        ip.textContent = '';
        ip.hidden = true;
        ipButton.textContent = 'IPを表示';
        ipButton.setAttribute('aria-expanded', 'false');
        return;
      }
      const version = ipViewVersion;
      ipButton.disabled = true;
      try {
        const address = await api.action('submissionIp', entry.id);
        if (!item.isConnected || version !== ipViewVersion) return;
        if (!address) {
          submissionStatus.textContent = '投稿元IPを取得できませんでした。';
          return;
        }
        ip.textContent = address;
        ip.hidden = false;
        ipButton.textContent = 'IPを隠す';
        ipButton.setAttribute('aria-expanded', 'true');
      } catch {
        if (version === ipViewVersion) submissionStatus.textContent = '投稿元IPを取得できませんでした。';
      } finally {
        ipButton.disabled = state?.blocked === true;
      }
    });
    use.addEventListener('click', () => run('useSubmission', entry.id));
    discard.addEventListener('click', () => run('discardSubmission', entry.id));
    actions.append(use, discard, ipButton, ip);
    item.append(text, actions);
    return { item, use, discard, ipButton, ip };
  }

  function renderSubmissions(entries) {
    const ids = new Set(entries.map(entry => entry.id));
    for (const [id, row] of rows) {
      if (ids.has(id)) continue;
      row.item.remove();
      rows.delete(id);
    }
    for (const entry of entries) {
      if (rows.has(entry.id)) continue;
      const row = makeSubmissionRow(entry);
      rows.set(entry.id, row);
      submissionList.append(row.item);
    }
    pendingCount.textContent = entries.length ? `（${entries.length}件）` : '';
    noSubmissions.hidden = entries.length !== 0;
  }

  function refreshControls() {
    if (!state) return;
    const locked = busy || state.blocked;
    draw.disabled = locked || state.remaining === 0;
    clear.disabled = locked || !state.current;
    hide.disabled = locked || !state.current?.canHide;
    restore.disabled = locked || !state.hiddenCount;
    reset.disabled = locked || !state.drawnCount;
    repeats.disabled = onStream.disabled = accepting.disabled = locked;
    for (const row of rows.values()) row.use.disabled = row.discard.disabled = locked;
    categories.querySelectorAll('input').forEach(box => { box.disabled = locked; });
  }

  function render(next) {
    if (!next || next.revision < (state?.revision ?? -1)) return;
    state = next;
    off.hidden = state.enabled;
    body.hidden = !state.enabled;
    if (!state.enabled) {
      closeIpViews();
      return;
    }
    view.render({ enabled: Boolean(state.current), revision: state.revision, topic: state.current });
    if (state.error) status.textContent = state.error;
    else if (!state.poolSize) status.textContent = '抽選するカテゴリを選んでください。';
    else if (!state.remaining) status.textContent = '選択中の話題をすべて引きました。「抽選の設定」から履歴をリセットできます。';
    else status.textContent = `引ける話題 ${state.remaining}件`;
    repeats.checked = state.avoidRepeats;
    onStream.checked = state.showOnStream;
    accepting.checked = state.accepting;
    renderSubmissions(state.submissions);
    categories.replaceChildren(...state.categories.map(category => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = category.on;
      box.addEventListener('change', () => run('category', category.id, box.checked));
      label.append(box, ` ${category.name}（${category.count}）`);
      return label;
    }));
    refreshControls();
  }

  async function run(action, ...args) {
    if (busy) return;
    busy = true;
    submissionStatus.textContent = '';
    refreshControls();
    try {
      render(await api.action(action, ...args));
    } catch (error) {
      render(state);
      const errorTarget = ['accepting', 'useSubmission', 'discardSubmission'].includes(action) ? submissionStatus : status;
      errorTarget.textContent = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      busy = false;
      refreshControls();
    }
  }

  draw.addEventListener('click', () => run('draw'));
  clear.addEventListener('click', () => run('clear'));
  hide.addEventListener('click', () => run('hide'));
  restore.addEventListener('click', () => run('restore'));
  reset.addEventListener('click', () => run('resetDrawn'));
  repeats.addEventListener('change', () => run('avoidRepeats', repeats.checked));
  onStream.addEventListener('change', () => run('showOnStream', onStream.checked));
  accepting.addEventListener('change', () => run('accepting', accepting.checked));
  window.addEventListener('otsumamiTabChanged', event => {
    if (event.detail?.tabName !== 'topics') closeIpViews();
  });
  const stop = api.onChanged(render);
  window.addEventListener('pagehide', stop, { once: true });
  render(await api.getState());
  panel.hidden = false;
}

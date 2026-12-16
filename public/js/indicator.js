// 配信者専用の通知バーと表示部の操作。
(() => {
  const api = window.electronAPI?.indicator;
  if (!api) return;
  const get = id => document.getElementById(id);
  const bar = document.querySelector('.indicator-bar');
  const viewport = document.querySelector('.indicator-menu-viewport');
  const menus = document.querySelector('.indicator-menus');
  const controls = [...document.querySelectorAll('[data-setting]')];
  const triggers = [...bar.querySelectorAll('[data-panel]')];
  const frame = get('toggleFrameBtn');
  const list = get('indicatorTopicList');
  const status = get('indicatorStatus');
  const rows = new Map();
  let panel = '';
  let config;
  let topicRevision = -1;
  let revealVersion = 0;

  let resizeFrame = 0;
  let layoutRequest = 0;
  let positionedLayout = null;

  function showPositionedMenu() {
    if (!positionedLayout || positionedLayout.request !== layoutRequest) return;
    const { width, height, menuHeight } = positionedLayout;
    // ネイティブ窓の変更が描画側に反映されてから表示する。
    if (Math.abs(innerWidth - width) > 1 || Math.abs(innerHeight - height) > 1) return;
    viewport.classList.toggle('is-positioned', menuHeight > 0);
  }

  function resize() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(async () => {
      resizeFrame = 0;
      const request = ++layoutRequest;
      const rect = bar.getBoundingClientRect();
      try {
        const layout = await window.electronAPI.resizeIndicator(
          viewport.offsetWidth, menus.offsetHeight, Math.ceil(rect.width + 8), Math.ceil(rect.height + 8)
        );
        if (!layout || request !== layoutRequest) return;
        const { barRight, barTop, menu, menuHeight } = layout;
        bar.style.right = `${barRight + 4}px`;
        bar.style.top = `${barTop + 3}px`;
        viewport.style.left = `${menu.x}px`;
        viewport.style.top = `${menu.y}px`;
        viewport.style.height = `${menuHeight}px`;
        positionedLayout = { ...layout, request };
        requestAnimationFrame(showPositionedMenu);
      } catch (failure) {
        console.error('[インジケーター] メニューの位置を調整できませんでした', failure);
      }
    });
  }
  window.addEventListener('resize', showPositionedMenu);
  // 別のファイルの欄（動画リクエスト）が中身を変えた時にも窓の大きさを合わせる
  window.addEventListener('indicator-resize', () => resize());

  function error(message) {
    status.textContent = String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    status.hidden = !message;
    resize();
  }

  function apply(state) {
    config = state;
    frame.setAttribute('aria-pressed', String(state.setup));
    for (const input of controls) {
      const value = state[input.dataset.setting];
      if (input.type === 'checkbox') input.checked = value;
      else if (document.activeElement !== input || input.closest('#indicatorBackground')) input.value = value;
    }
    const backgroundStyle = get('indicatorBackgroundStyle');
    const hidden = state.background !== 'custom';
    const changed = backgroundStyle.hidden !== hidden;
    backgroundStyle.hidden = hidden;
    get('indicatorBackgroundPercent').textContent = `${state.backgroundTransparency}%`;
    if (changed) resize();
  }

  async function change(key, value) {
    try {
      const next = await api.set(key, value);
      apply(next);
    } catch (failure) {
      error(failure.message);
      api.getState().then(apply).catch(() => {});
    }
  }

  function hideIp(row) {
    row.ip.hidden = true;
    row.ip.textContent = '';
    row.ipButton.textContent = 'IPを表示';
    row.ipButton.setAttribute('aria-expanded', 'false');
  }

  function openPanel(name) {
    const wasDrawing = panel === 'indicatorPen';
    panel = name;
    layoutRequest++;
    viewport.classList.remove('is-positioned');
    error('');
    revealVersion++;
    for (const row of rows.values()) hideIp(row);
    for (const button of triggers) {
      const open = button.dataset.panel === name;
      get(button.dataset.panel).hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }
    if (wasDrawing !== (panel === 'indicatorPen')) change('drawing', panel === 'indicatorPen');
    resize();
  }

  function makeRow(entry) {
    const element = document.createElement('li');
    const text = document.createElement('p');
    text.textContent = entry.text;
    const actions = document.createElement('div');
    actions.className = 'indicator-row';
    const button = title => Object.assign(document.createElement('button'), { type:'button', textContent:title });
    const use = button('この話題で話す');
    const remove = button('消す');
    const ipButton = button('IPを表示');
    const ip = document.createElement('code');
    ip.id = `indicatorTopicIp-${entry.id}`;
    ipButton.setAttribute('aria-controls', ip.id);
    const row = { element, ipButton, ip };
    hideIp(row);
    for (const [control, operation] of [[use, 'useSubmission'], [remove, 'discardSubmission']]) {
      control.onclick = async () => {
        use.disabled = remove.disabled = true;
        try { showTopics(await api.topicAction(operation, entry.id)); }
        catch (failure) { error(failure.message); }
        finally { use.disabled = remove.disabled = false; }
      };
    }
    ipButton.onclick = async () => {
      if (!ip.hidden) { hideIp(row); resize(); return; }
      const version = revealVersion;
      ipButton.disabled = true;
      try {
        const address = await api.topicAction('submissionIp', entry.id);
        if (!element.isConnected || version !== revealVersion) return;
        if (!address) { error('投稿元IPを取得できませんでした。'); return; }
        ip.hidden = false;
        ip.textContent = address;
        ipButton.textContent = 'IPを隠す';
        ipButton.setAttribute('aria-expanded', 'true');
        resize();
      } catch (failure) { if (version === revealVersion) error(failure.message); }
      finally { ipButton.disabled = false; }
    };
    actions.append(use, remove, ipButton, ip);
    element.append(text, actions);
    return row;
  }

  function showTopics(state) {
    if (!state || state.revision < topicRevision) return;
    topicRevision = state.revision;
    const entries = state.enabled ? state.submissions : [];
    const ids = new Set(entries.map(entry => entry.id));
    for (const [id, row] of rows) {
      if (ids.has(id)) continue;
      row.element.remove();
      rows.delete(id);
    }
    for (const entry of entries) {
      if (rows.has(entry.id)) continue;
      const row = makeRow(entry);
      rows.set(entry.id, row);
      list.append(row.element);
    }
    const count = get('indicatorTopicCount');
    count.hidden = entries.length === 0;
    count.textContent = entries.length > 99 ? '99+' : String(entries.length);
    const button = triggers[0];
    button.disabled = !state.enabled;
    button.setAttribute('aria-label', `届いた話題、未処理${entries.length}件`);
    get('indicatorNoTopics').hidden = entries.length !== 0;
    if (!state.enabled && panel === 'indicatorTopics') openPanel('');
    else resize();
  }

  for (const button of triggers) button.onclick = () => openPanel(panel === button.dataset.panel ? '' : button.dataset.panel);
  frame.onclick = () => { if (config) change('setup', !config.setup); };
  for (const input of controls) {
    const live = !input.closest('#indicatorBackground') && ['textarea','range','color'].includes(input.type);
    const event = live ? 'input' : 'change';
    input.addEventListener(event, () => {
      const value = input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) : input.value;
      change(input.dataset.setting, value);
    });
  }
  get('indicatorBackgroundTransparency').addEventListener('input', event => {
    get('indicatorBackgroundPercent').textContent = `${event.target.value}%`;
  });
  for (const button of document.querySelectorAll('[data-drawing-edit]')) {
    button.onclick = () => api.editDrawing(button.dataset.drawingEdit).catch(failure => error(failure.message));
  }
  window.addEventListener('keydown', event => { if (event.key === 'Escape') openPanel(''); });
  window.electronAPI.onFeatureToggled((name, value) => { if (name === 'theme') document.body.dataset.theme = value; });
  const sharedOption = document.querySelector('[data-setting="background"] option[value="shared"]');
  let receivedDrawingAvailability = false;
  window.electronAPI.onSharedDrawingAvailable(allowed => {
    receivedDrawingAvailability = true;
    sharedOption.disabled = allowed !== true;
  });
  window.electronAPI.getSharedDrawing().then(state => {
    if (!receivedDrawingAvailability) sharedOption.disabled = state.allowed !== true;
  }).catch(() => {});
  const matchingNotice = get('matchingNotice');
  let matchingRevision = -1;
  let fullMatching = null;
  function showMatching(state) {
    if (!state || state.revision < matchingRevision) return;
    matchingRevision = state.revision;
    const entry = state.current;
    const full = entry?.full && !entry.closed ? entry.id : null;
    if (full === fullMatching) return;
    fullMatching = full;
    matchingNotice.hidden = !full;
    if (full) matchingNotice.textContent = `募集の定員に達しました　${entry.title}（${entry.count}/${entry.limit}人）`;
    resize();
  }
  matchingNotice.onclick = () => { matchingNotice.hidden = true; resize(); };
  window.electronAPI.matching?.onIndicator(showMatching);
  window.electronAPI.matching?.getIndicator().then(showMatching).catch(() => {});
  api.onTopics(showTopics);
  api.getTopics().then(showTopics).catch(failure => error(failure.message));
  api.getState().then(state => {
    apply(state);
    if (state.drawing) change('drawing', false);
  }).catch(failure => error(failure.message));
  new ResizeObserver(resize).observe(bar);
  resize();
})();

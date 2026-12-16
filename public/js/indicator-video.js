// インジケーターの動画リクエストの窓：止める・飛ばす・シーク・音量・位置と大きさ・受付
(() => {
  const api = window.electronAPI?.videoRequest;
  const get = id => document.getElementById(id);
  const button = get('indicatorVideoBtn');
  if (!api || !button) return;
  const el = {
    dot: get('indicatorVideoDot'), count: get('indicatorVideoCount'), title: get('indicatorVideoTitle'), sub: get('indicatorVideoSub'),
    seek: get('indicatorVideoSeek'), position: get('indicatorVideoPosition'), duration: get('indicatorVideoDuration'),
    pause: get('indicatorVideoPause'), skip: get('indicatorVideoSkip'), volume: get('indicatorVideoVolume'), mute: get('indicatorVideoMute'),
    corner: get('indicatorVideoCorner'), size: get('indicatorVideoSize'), accept: get('indicatorVideoAccept'), status: get('indicatorStatus')
  };
  const CORNER_NAMES = { center: '中央', 'top-left': '左上', 'top-right': '右上', 'bottom-left': '左下', 'bottom-right': '右下' };
  let state = null;
  let seeking = false;
  const resize = () => window.dispatchEvent(new Event('indicator-resize'));
  const time = seconds => {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, rest = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
  };

  function showError(message) {
    el.status.textContent = String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    el.status.hidden = !message;
    resize();
  }

  async function act(action, value) {
    try { await api.action(action, value); showError(''); }
    catch (error) { showError(error.message); api.getIndicator().then(apply).catch(() => {}); }
  }

  function fillSelect(select, values, label) {
    if (select.options.length === values.length) return;
    select.replaceChildren(...values.map(value => new Option(label(value), String(value))));
  }

  function showProgress(progress) {
    if (!state?.current || seeking) return;
    const duration = Math.max(0, Math.floor(progress.duration || 0));
    el.seek.max = String(duration);
    el.seek.value = String(Math.min(duration, Math.floor(progress.position || 0)));
    el.position.textContent = time(progress.position);
    el.duration.textContent = time(duration);
  }

  function apply(next) {
    if (!next || (state && next.revision < state.revision)) return;
    state = next;
    button.hidden = !next.enabled;
    if (!next.enabled && button.getAttribute('aria-expanded') === 'true') button.click();
    const current = next.current;
    el.dot.hidden = !current;
    el.count.hidden = !next.waiting;
    el.count.textContent = String(next.waiting);
    el.title.textContent = current ? current.title : '流れていません';
    el.sub.textContent = current?.state === 'loading' ? '読み込んでいます' : `待ち ${next.waiting}件`;
    const playing = current?.state === 'playing';
    el.seek.disabled = !playing;
    el.pause.disabled = !playing;
    el.skip.disabled = !current;
    el.pause.textContent = next.paused ? '再開' : '一時停止';
    if (document.activeElement !== el.volume) el.volume.value = String(next.volume);
    el.mute.setAttribute('aria-pressed', String(next.muted));
    fillSelect(el.corner, next.limits.corners, value => CORNER_NAMES[value] || value);
    fillSelect(el.size, next.limits.sizes, value => `${value}%`);
    el.corner.value = next.corner;
    el.size.value = String(next.size);
    el.accept.checked = next.accepting;
    el.accept.disabled = !next.enabled;
    if (!current) { el.seek.max = '0'; el.seek.value = '0'; el.position.textContent = '0:00'; el.duration.textContent = '0:00'; }
    else showProgress(next.progress);
    resize();
  }

  // シーク：動かしている間は時間だけ変え、離した所で表示部の動画を飛ばす
  el.seek.addEventListener('input', () => { seeking = true; el.position.textContent = time(el.seek.value); });
  el.seek.addEventListener('change', () => { seeking = false; act('seek', Number(el.seek.value)); });
  el.pause.addEventListener('click', () => act('pause', !state?.paused));
  el.skip.addEventListener('click', () => act('skip'));
  el.volume.addEventListener('change', () => act('volume', Number(el.volume.value)));
  el.mute.addEventListener('click', () => act('muted', !state?.muted));
  el.corner.addEventListener('change', () => act('corner', el.corner.value));
  el.size.addEventListener('change', () => act('size', Number(el.size.value)));
  el.accept.addEventListener('change', () => act('accepting', el.accept.checked));

  api.onIndicator(apply);
  api.onProgress(progress => { if (progress?.id === state?.current?.id) showProgress(progress); });
  api.getIndicator().then(apply).catch(() => {});
})();

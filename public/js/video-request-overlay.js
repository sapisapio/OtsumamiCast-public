// 表示部の動画リクエスト。長さなどの確認中もプレイヤーは動かすが、映像と音は出さない。
(() => {
  const api = window.electronAPI?.videoRequest;
  const layer = document.getElementById('videoRequestLayer');
  const frame = document.getElementById('videoRequestFrame');
  if (!api || !layer || !frame) return;

  const MARGIN = 12;
  let state = null;
  let active = null;
  let loading = null;

  function loadYouTube() {
    if (window.YT?.Player) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      const script = document.createElement('script');
      const onReady = () => {
        finish();
        previous?.();
      };
      const timer = setTimeout(() => finish(Error('YouTube の準備が間に合いませんでした')), 10000);
      function finish(error) {
        clearTimeout(timer);
        if (window.onYouTubeIframeAPIReady === onReady) window.onYouTubeIframeAPIReady = previous;
        script.onerror = null;
        if (error) {
          loading = null;
          script.remove();
          reject(error);
        } else resolve();
      }
      window.onYouTubeIframeAPIReady = onReady;
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => finish(Error('YouTube を読み込めませんでした'));
      document.head.append(script);
    });
    return loading;
  }

  // 大きさは表示部の幅に対する割合。縦横比は16:9を保つ。
  function place() {
    if (!state) return;
    const width = innerWidth, height = innerHeight;
    const full = state.size >= 100;
    const room = { w: Math.max(0, width - (full ? 0 : MARGIN * 2)), h: Math.max(0, height - (full ? 0 : MARGIN * 2)) };
    let w = Math.min(room.w, width * state.size / 100);
    let h = w * 9 / 16;
    if (h > room.h) { h = room.h; w = h * 16 / 9; }
    const left = { center: (width - w) / 2, 'top-left': MARGIN, 'bottom-left': MARGIN }[state.corner] ?? width - w - MARGIN;
    const top = { center: (height - h) / 2, 'top-left': MARGIN, 'top-right': MARGIN }[state.corner] ?? height - h - MARGIN;
    Object.assign(frame.style, { width: `${Math.round(w)}px`, height: `${Math.round(h)}px`,
      left: `${Math.round(full ? (width - w) / 2 : left)}px`, top: `${Math.round(full ? (height - h) / 2 : top)}px` });
  }

  function report(entry, event) {
    if (active === entry) api.report({ ...event, id: entry.id }).catch(() => {});
  }

  function stopPlayer() {
    const previous = active;
    active = null;
    try { previous?.player?.destroy(); } catch {}
    frame.replaceChildren();
  }

  function applyPlayback() {
    const accepted = active?.started && state.current?.state === 'playing';
    layer.classList.toggle('is-validating', !accepted);
    if (!active?.ready) return;
    const { player } = active;
    try {
      if (!accepted || state.muted) player.mute(); else player.unMute();
      player.setVolume(state.volume);
      if (!accepted) return;
      if (state.paused !== active.paused) {
        if (state.paused) player.pauseVideo(); else if (active.paused) player.playVideo();
        active.paused = state.paused;
      }
      if (state.seek.seq > active.lastSeek) player.seekTo(state.seek.to, true);
      active.lastSeek = state.seek.seq;
    } catch {}
  }

  function observeTime(entry) {
    try {
      const player = entry.player;
      const duration = player.getDuration();
      const position = player.getCurrentTime();
      if (entry.started) {
        report(entry, { kind: 'progress', duration, position });
      } else if (entry.playing) {
        const live = player.getVideoData?.()?.isLive === true;
        // 準備直後は長さがまだ取れないことがある。音も映像も出さずに待つ。
        if (!live && !(duration > 0)) return;
        entry.started = true;
        report(entry, { kind: 'playing', duration, position, live });
        // 開き直した表示部では、この動画を本体で確認済みの場合がある。
        applyPlayback();
      }
    } catch {}
  }

  async function startPlayer(entry, videoId) {
    try {
      await loadYouTube();
      if (active !== entry) return;
      const target = document.createElement('div');
      frame.replaceChildren(target);
      // 再生器を動画ごとに作り、前の動画から遅れて届く知らせを分ける。
      entry.player = new window.YT.Player(target, {
        host: 'https://www.youtube-nocookie.com',
        width: '100%', height: '100%', videoId,
        playerVars: { autoplay: 0, controls: 0, disablekb: 1, fs: 0, rel: 0, iv_load_policy: 3, playsinline: 1, origin: location.origin },
        events: {
          onReady: event => {
            if (active !== entry) return;
            entry.player = event.target;
            entry.ready = true;
            try {
              event.target.mute();
              event.target.playVideo();
            } catch { report(entry, { kind: 'error', code: -1 }); }
          },
          onStateChange: event => {
            if (active !== entry) return;
            entry.playing = event.data === window.YT.PlayerState.PLAYING;
            if (entry.playing && !entry.started) observeTime(entry);
            else if (event.data === window.YT.PlayerState.ENDED) report(entry, { kind: 'ended' });
          },
          onError: event => report(entry, { kind: 'error', code: event.data })
        }
      });
    } catch {
      report(entry, { kind: 'error', code: -1 });
    }
  }

  function apply(next) {
    if (!next || (state && next.revision < state.revision)) return;
    state = next;
    const item = state.current;
    if (active?.id !== item?.id) {
      stopPlayer();
      if (item) {
        active = { id: item.id, lastSeek: state.seek.seq };
        startPlayer(active, item.videoId);
      }
    }
    layer.hidden = !item;
    place();
    applyPlayback();
  }

  const ticker = setInterval(() => { if (active?.ready) observeTime(active); }, 1000);
  const off = api.onDisplay(apply);
  api.getDisplay().then(apply).catch(() => {});
  window.addEventListener('resize', place);
  window.addEventListener('pagehide', () => { off(); clearInterval(ticker); stopPlayer(); }, { once: true });
})();

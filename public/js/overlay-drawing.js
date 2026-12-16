// 全体お絵かきを背景に映し、配信者の手描きは独立した層に描く。
(() => {
  const preload = window.electronAPI;
  const api = preload?.indicator;
  if (!api) return;
  const background = document.getElementById('overlayBackground');
  const shared = document.getElementById('overlaySharedDrawing');
  const board = DrawingBoard.createShared(shared);
  const canvas = document.getElementById('overlayFreeDrawing');
  const input = document.getElementById('overlayDrawingInput');
  const ctx = canvas.getContext('2d');
  const strokes = [];
  let active = null;
  let width = 0;
  let height = 0;
  let resizeTimer;
  let config;
  let sharedState;
  let sharedLoad;
  let reloadShared = false;

  function showShared(state) {
    sharedState = state;
    const visible = config.background === 'shared' && state.enabled;
    shared.hidden = !visible;
    background.classList.toggle('has-shared-drawing', visible);
  }

  function syncShared() {
    if (sharedLoad) { reloadShared = true; return; }
    sharedLoad = preload.getSharedDrawing().then(state => {
      if (config.background !== 'shared') return;
      if (sharedState && (state.epoch < sharedState.epoch ||
          (state.epoch === sharedState.epoch && state.version < sharedState.version))) return;
      board.reset(state.patch, state.upper);
      showShared(state);
    }).catch(console.error).finally(() => {
      sharedLoad = null;
      if (reloadShared && config.background === 'shared') {
        reloadShared = false;
        syncShared();
      }
    });
  }

  preload.onSharedDrawing(event => {
    if (config?.background !== 'shared') return;
    if (event.kind === 'reset' && (!sharedState || event.epoch >= sharedState.epoch)) {
      board.reset();
      showShared(event);
    } else if (event.epoch === sharedState?.epoch && event.version === sharedState.version + 1 &&
               ['stroke', 'undo', 'redo'].includes(event.kind)) {
      board.receive(event);
      showShared(event);
    } else if (event.epoch !== sharedState?.epoch || event.version !== sharedState?.version) {
      syncShared();
    } else {
      showShared(event);
    }
  });

  function renderStroke(stroke, start = 0) {
    if (!width || !height) return;
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    ctx.fillStyle = ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = ctx.lineJoin = 'round';
    const { points } = stroke;
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(points[0][0] * width, points[0][1] * height, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.moveTo(points[start][0] * width, points[start][1] * height);
    for (let i = start + 1; i < points.length; i++) {
      ctx.lineTo(points[i][0] * width, points[i][1] * height);
    }
    ctx.stroke();
  }

  function redraw() {
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokes) renderStroke(stroke);
  }

  function point(event) {
    const rect = input.getBoundingClientRect();
    const clamp = value => Math.max(0, Math.min(1, value));
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }

  function stopDrawing() {
    if (!active) return;
    const pointer = active.pointer;
    active = null;
    if (input.hasPointerCapture(pointer)) input.releasePointerCapture(pointer);
  }

  input.addEventListener('pointerdown', event => {
    if (!config?.drawing || event.button !== 0 || active || strokes.length >= 256) return;
    const stroke = { color:config.ink, width:config.penWidth, points:[point(event)] };
    strokes.push(stroke);
    active = { pointer:event.pointerId, stroke };
    input.setPointerCapture(event.pointerId);
    renderStroke(stroke);
  });
  input.addEventListener('pointermove', event => {
    if (!active || active.pointer !== event.pointerId || active.stroke.points.length >= 2048) return;
    const points = active.stroke.points;
    points.push(point(event));
    renderStroke(active.stroke, points.length - 2);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    input.addEventListener(name, event => { if (active?.pointer === event.pointerId) stopDrawing(); });
  }
  preload.onDrawingEdit(action => {
    stopDrawing();
    if (action === 'undo') strokes.pop();
    else if (action === 'clear') strokes.length = 0;
    redraw();
  });
  function resizeCanvas() {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const nextWidth = canvas.clientWidth;
    const nextHeight = canvas.clientHeight;
    const pixelsWide = Math.min(4096, Math.round(nextWidth * ratio));
    const pixelsHigh = Math.min(4096, Math.round(nextHeight * ratio));
    if (width === nextWidth && height === nextHeight &&
        canvas.width === pixelsWide && canvas.height === pixelsHigh) return;
    width = nextWidth;
    height = nextHeight;
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    redraw();
  }
  resizeCanvas();
  const observer = new ResizeObserver(() => {
    // 枠を動かしている間は既存の絵を拡大縮小し、操作が落ち着いてから描き直す。
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeCanvas, 100);
  });
  observer.observe(canvas);
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    clearTimeout(resizeTimer);
  }, { once: true });

  function apply(state) {
    const before = config?.background;
    config = state;
    background.dataset.background = state.background;
    background.dataset.shape = state.backgroundShape;
    background.dataset.pattern = state.backgroundPattern;
    background.dataset.outline = String(state.backgroundOutline);
    background.style.setProperty('--background-color', state.backgroundColor);
    background.style.setProperty('--background-opacity', String(1 - state.backgroundTransparency / 100));
    input.hidden = !state.drawing;
    if (!state.drawing) stopDrawing();
    if (state.background !== 'shared') {
      sharedState = null;
      reloadShared = false;
      shared.hidden = true;
      background.classList.remove('has-shared-drawing');
    } else if (before !== 'shared') syncShared();
  }
  let received = false;
  api.onChanged(state => { received = true; apply(state); });
  api.getState().then(state => { if (!received) apply(state); }).catch(console.error);
})();

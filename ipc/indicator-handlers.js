// インジケーターだけが表示部の編集を指示できる。
const backgrounds = new Set(['none', 'shared', 'corners', 'custom']);
const shapes = new Set(['round', 'square']);
const patterns = new Set(['none', 'check', 'grid', 'stripe', 'dots', 'diamond']);
const backgroundDefaults = {
  backgroundColor: '#dce8f5', backgroundTransparency: 0, backgroundShape: 'round',
  backgroundPattern: 'none', backgroundOutline: false
};
const backgroundKeys = Object.keys(backgroundDefaults);
const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function registerIndicatorControls({ ipcMain, isIndicator, isDisplay, overlayManager, settings, settingsDir }) {
  let loaded = false;
  const hovered = new Set();
  function refreshClickThrough() {
    overlayManager.setClickThrough(!state.setup && !state.drawing && hovered.size === 0);
  }
  const state = {
    setup: true, drawing: false, background: 'none', ...backgroundDefaults,
    text: '離席中', textVisible: false, textSize: 40, stroke: true, strokeWidth: 3, strokeColor: '#111111',
    ink: '#2f6eb9', penWidth: 5
  };
  const validators = {
    setup: value => typeof value === 'boolean',
    drawing: value => typeof value === 'boolean',
    background: value => backgrounds.has(value),
    backgroundColor: hex,
    backgroundTransparency: value => integer(value, 0, 100),
    backgroundShape: value => shapes.has(value),
    backgroundPattern: value => patterns.has(value),
    backgroundOutline: value => typeof value === 'boolean',
    text: value => typeof value === 'string' && value.length <= 300,
    textVisible: value => typeof value === 'boolean',
    textSize: value => integer(value, 18, 96),
    stroke: value => typeof value === 'boolean',
    strokeWidth: value => integer(value, 0, 8),
    strokeColor: hex,
    ink: hex,
    penWidth: value => integer(value, 1, 20)
  };
  function loadBackground() {
    if (loaded) return;
    const saved = settings.readSettings(settingsDir());
    const stored = saved.overlayBackground;
    if (backgrounds.has(stored)) {
      state.background = stored;
    } else if (['soft', 'plain', 'showy'].includes(stored)) {
      state.background = 'custom';
      if (stored === 'plain') {
        Object.assign(state, { backgroundColor: '#d1d9de', backgroundShape: 'square' });
      } else {
        state.backgroundOutline = true;
      }
    }
    const style = saved.overlayBackgroundStyle;
    // 以前の縁取りは独立した設定へ、チェックと格子は背景全体のパターンへ移す。
    const legacyFrame = style?.backgroundFrame;
    if (legacyFrame === 'outline') state.backgroundOutline = true;
    else if (patterns.has(legacyFrame)) state.backgroundPattern = legacyFrame;
    for (const key of backgroundKeys) {
      const value = style?.[key];
      if (validators[key](value)) state[key] = value;
    }
    loaded = true;
  }
  ipcMain.handle('indicator-controls-state', event => {
    if (!isIndicator(event) && !isDisplay(event)) throw Error('表示部の管理画面だけで使用できます');
    loadBackground();
    if (isDisplay(event)) { hovered.clear(); refreshClickThrough(); }
    return { ...state };
  });
  ipcMain.handle('indicator-controls-set', (event, key, value) => {
    if (!isIndicator(event) || !Object.hasOwn(validators, key) || !validators[key](value)) throw Error('表示部の設定が不正です');
    loadBackground();
    if (state[key] === value) return { ...state };
    if (key === 'background' || backgroundKeys.includes(key)) {
      const next = { ...state, [key]: value };
      const style = Object.fromEntries(backgroundKeys.map(name => [name, next[name]]));
      settings.writeSettings(settingsDir(), { overlayBackground: next.background, overlayBackgroundStyle: style });
    }
    state[key] = value;
    if (key === 'setup' || key === 'drawing') refreshClickThrough();
    overlayManager.sendToDisplay('indicator-controls', { ...state });
    return { ...state };
  });
  ipcMain.handle('overlay-control-hover', (event, target, active) => {
    if (!isDisplay(event) || !['text', 'topic', 'matching', 'poll', 'drum'].includes(target) || typeof active !== 'boolean') return;
    if (hovered.has(target) === active) return;
    if (active) hovered.add(target);
    else hovered.delete(target);
    refreshClickThrough();
  });
  ipcMain.handle('indicator-drawing-edit', (event, action) => {
    if (!isIndicator(event) || !['undo', 'clear'].includes(action)) throw Error('お絵かきの操作が不正です');
    overlayManager.sendToDisplay('indicator-drawing-edit', action);
  });
}

module.exports = { registerIndicatorControls };

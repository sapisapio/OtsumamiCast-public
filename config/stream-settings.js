/**
 * 配信向けの窓とショートカットキーの設定を、想定した形と範囲に揃える
 */

const EFFECTS = ['standard', 'shadow', 'glow', 'echo', 'double', 'hollow', 'neon', 'glitch', 'terminal', 'gloss',
  'gold', 'silver', 'copper', 'hologram', 'sparkle', 'fancy', 'gaming'];
const BACKGROUNDS = ['none', 'smoke', 'frost', 'gradient', 'neon', 'washi', 'chalk', 'game'];
const SKINS = ['outline', 'bubble', 'card', 'neon', 'vertical', 'chat', 'talk', 'pop', 'washi', 'terminal', 'rpg', 'rpgblue', 'glass'];
const TIMER_MODES = ['countdown', 'countup', 'pomodoro', 'alarm'];
const KINDS = ['telop', 'comments', 'freeTelop', 'clock', 'timer'];
const HOTKEYS = { stream: 'F2', stop: 'F8', first: 'F9', prev: 'F10', next: 'F11', last: 'Control+F12' };

const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const int = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
};
const color = (value, fallback) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback);
const pick = (value, list, fallback) => (list.includes(value) ? value : fallback);
const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
const theme = (value) => (value === 'light' ? 'light' : 'dark');
// Electron のキーの書き方（Control+Shift+F9 など）だけを受け付ける
const accelerator = (value, fallback) =>
  typeof value === 'string' && (value === '' || /^((Control|Alt|Shift|Super)\+){0,3}([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Insert|Delete|Home|End|PageUp|PageDown|Up|Down|Left|Right|num[0-9])$/.test(value))
    ? value : fallback;

function normalizeStream(value) {
  const v = object(value);
  const telop = object(v.telop);
  const comments = object(v.comments);
  const free = object(v.freeTelop);
  const timer = object(v.timer);
  const hotkeys = object(v.hotkeys);
  const keys = object(hotkeys.keys);
  return {
    telop: {
      fontSize: int(telop.fontSize, 12, 200, 40),
      effect: pick(telop.effect, EFFECTS, 'standard'),
      effectColor: color(telop.effectColor, ''),
      background: pick(telop.background, BACKGROUNDS, 'none'),
      bgTransparency: int(telop.bgTransparency, 0, 100, 0),
      titleBand: bool(telop.titleBand, true),
      titleBack: color(telop.titleBack, '#1f2937'),
      titleText: color(telop.titleText, '#eef2f7'),
      titleBorder: color(telop.titleBorder, '#ffffff'),
      titleBorderOn: bool(telop.titleBorderOn, true),
      textColor: color(telop.textColor, '#ffffff'),
      outlineColor: color(telop.outlineColor, '#000000'),
      outlineWidth: int(telop.outlineWidth, 0, 20, 3),
      instant: bool(telop.instant, false),
      linger: int(telop.linger, 0, 60, 5)
    },
    comments: {
      skin: pick(comments.skin, SKINS, 'outline'),
      fontSize: int(comments.fontSize, 10, 100, 24),
      count: int(comments.count, 1, 50, 10),
      bgTransparency: int(comments.bgTransparency, 0, 100, 0),
      textColor: color(comments.textColor, ''),
      showNumber: bool(comments.showNumber, false),
      showName: bool(comments.showName, true),
      showTime: bool(comments.showTime, true),
      slide: bool(comments.slide, true)
    },
    freeTelop: {
      text: typeof free.text === 'string' && free.text.length <= 500 ? free.text : '',
      fontSize: int(free.fontSize, 12, 200, 48),
      textColor: color(free.textColor, '#ffffff'),
      outlineColor: color(free.outlineColor, '#000000'),
      outlineWidth: int(free.outlineWidth, 0, 20, 4),
      font: free.font === 'system' ? 'system' : 'bundled'
    },
    clock: { theme: theme(object(v.clock).theme) },
    timer: {
      theme: theme(timer.theme),
      mode: pick(timer.mode, TIMER_MODES, 'countdown'),
      countdownMin: int(timer.countdownMin, 1, 600, 15),
      focusMin: int(timer.focusMin, 1, 180, 25),
      breakMin: int(timer.breakMin, 1, 60, 5),
      longBreakMin: int(timer.longBreakMin, 1, 120, 15),
      alarmAt: typeof timer.alarmAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(timer.alarmAt) ? timer.alarmAt : '22:00',
      volume: int(timer.volume, 0, 100, 70)
    },
    // 前回開いていた窓（起動時に開き直す）
    open: Array.isArray(v.open) ? KINDS.filter((kind) => v.open.includes(kind)) : [],
    hotkeys: {
      enabled: bool(hotkeys.enabled, false),
      keys: Object.fromEntries(Object.entries(HOTKEYS).map(([action, key]) => [action, accelerator(keys[action], key)]))
    }
  };
}

module.exports = { normalizeStream, EFFECTS, BACKGROUNDS, SKINS, TIMER_MODES, HOTKEYS };

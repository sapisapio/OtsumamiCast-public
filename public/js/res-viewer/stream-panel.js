// 配信向けの窓（テロップ・配信コメント・自由テロップ・時計・タイマー）とショートカットキーの操作

import { splitDateTime } from './res-format.js';
import { createTimer, read, start, pause, toggle, reset, MODES } from '../stream/gadget-timer.js';

const EFFECTS = [['standard', '標準（文字色と縁取り）'], ['shadow', 'ドロップシャドウ'], ['glow', 'グロウ'], ['echo', 'エコー'],
  ['double', '縁取り二重'], ['hollow', '中抜き'], ['neon', 'ネオン'], ['glitch', 'グリッチ'], ['terminal', 'ターミナル'],
  ['gloss', '光沢（好きな色）'], ['gold', '金'], ['silver', '銀'], ['copper', '銅'], ['hologram', 'レインボー'],
  ['sparkle', 'きらきら'], ['fancy', 'ゲーミング女子'], ['gaming', 'ゲーミング男子']];
const BACKGROUNDS = [['none', 'なし（透明）'], ['smoke', '黒'], ['frost', 'すりガラス'], ['gradient', 'グラデーション'],
  ['neon', 'ネオン枠'], ['washi', '和紙'], ['chalk', '黒板'], ['game', 'ゲーム窓']];
/**
 * 装飾ごとに効く設定（effect：装飾の色、text：文字の色、outline：縁取りの色、width：縁取りの太さ）。
 * 効かない設定はメニューから隠す
 */
const EFFECT_USES = {
  standard: ['text', 'outline', 'width'],
  shadow: ['effect', 'text'],
  glow: ['effect', 'text'],
  echo: ['effect', 'text', 'outline', 'width'],
  double: ['effect', 'text', 'outline', 'width'],
  hollow: ['effect', 'width'],
  neon: ['effect'],
  glitch: ['effect', 'text', 'outline', 'width'],
  terminal: [],
  gloss: ['effect', 'outline'],
  gold: ['outline'],
  silver: ['outline'],
  copper: ['outline'],
  hologram: ['outline'],
  sparkle: ['effect', 'outline'],
  fancy: ['outline'],
  gaming: ['outline']
};
const effectUses = (effect, what) => (EFFECT_USES[effect] || EFFECT_USES.standard).includes(what);
// 背景（パネル）のないスキン
const BARE_SKINS = ['outline', 'chat', 'vertical'];

const SKINS = [['outline', '縁取り'], ['bubble', '吹き出し'], ['card', 'カード'], ['neon', 'ネオン'], ['vertical', '縦書き'],
  ['chat', 'チャット'], ['talk', 'トーク'], ['pop', 'ポップ'], ['washi', '和風'], ['terminal', 'ターミナル'],
  ['rpg', 'RPG（黒）'], ['rpgblue', 'RPG（青）'], ['glass', 'ガラス']];
const WINDOWS = [['telop', 'テロップ'], ['comments', '配信コメント'], ['freeTelop', '自由テロップ'], ['clock', '時計'], ['timer', 'タイマー']];
const HOTKEY_LABELS = [['stream', '配信コメント窓の表示切替'], ['stop', '読み上げをやめる'], ['first', '最初のレス'],
  ['prev', '前のレス'], ['next', '次のレス'], ['last', '最後のレス']];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** キー操作を Electron のキーの書き方（Control+Shift+F9 など）にする。修飾キーだけなら '' */
export function acceleratorFromEvent(event) {
  const key = event.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return '';
  let name = '';
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) name = key;
  else if (/^[a-z0-9]$/i.test(key)) name = key.toUpperCase();
  else name = { ' ': 'Space', Tab: 'Tab', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp',
    PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }[key] || '';
  if (!name) return '';
  const mods = [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift'].filter(Boolean);
  return [...mods, name].join('+');
}

/**
 * @param {object} options
 * @param {object} options.api electronAPI.stream
 * @param {() => object} options.getSettings レスビューワの設定（stream を含む）
 * @param {(patch: object) => void} options.save
 * @param {(action: string) => void} options.onHotkey
 * @param {(message: string, isError?: boolean) => void} options.setStatus
 */
export function createStreamControl({ api, getSettings, save, onHotkey, setStatus }) {
  const open = new Set();
  const syncs = [];
  const shows = [];          // 設定によって出したり隠したりする項目
  let telop = null;          // { title, text, aa, shown }
  let lingerTimer = null;
  let telopPreview = false;  // テロップの設定を開いている間は、見本の文字を出しておく
  let comments = [];
  const timer = createTimer();

  const stream = () => getSettings().stream;
  const update = (section, patch) => {
    const current = stream();
    save({ stream: { ...current, [section]: { ...current[section], ...patch } } });
    sendAll();
    shows.forEach((show) => show());
  };

  /** test が偽のあいだ、その項目を隠す（効かない設定を並べないため） */
  const showWhen = (node, test) => {
    const show = () => { node.hidden = !test(stream()); };
    shows.push(show);
    syncs.push(show);
  };

  // ---------- 窓へ送る ----------

  const PREVIEW_TEXT = 'これはテロップの表示テストです。設定を変えると、すぐにここへ反映されます。';

  function sendTelop() {
    let data = telop || { title: '', text: '' };
    // 読み上げ中はそのレスを優先し、読んでいない間だけ見本を出す
    if (telopPreview && !data.text) data = { title: data.title || 'テスト用のスレッド名', text: PREVIEW_TEXT, shown: -1 };
    api.send('telop', { ...data, shown: stream().telop.instant ? -1 : data.shown, style: stream().telop });
  }

  function sendComments() {
    const style = stream().comments;
    api.send('comments', { style, items: comments.slice(-style.count) });
  }

  function sendFreeTelop() {
    const s = stream().freeTelop;
    api.send('freeTelop', { text: s.text, style: s });
  }

  function syncTimerOptions() {
    const s = stream().timer;
    Object.assign(timer, { mode: s.mode, countdownMin: s.countdownMin, focusMin: s.focusMin, breakMin: s.breakMin, longBreakMin: s.longBreakMin, alarmAt: s.alarmAt });
  }

  function sendGadgets() {
    syncTimerOptions();
    api.send('clock', { theme: stream().clock.theme });
    api.send('timer', { theme: stream().timer.theme, state: { ...timer } });
  }

  function sendAll() {
    sendTelop();
    sendComments();
    sendFreeTelop();
    sendGadgets();
  }

  // タイマーはこの画面で数え、時間になったら音を鳴らす。窓を閉じている間は止まっている
  let suspended = false; // レス欄が別窓へ移っている間は、こちらのタイマーは止めておく
  setInterval(() => {
    if (suspended || !open.has('timer')) return;
    const reading = read(timer, Date.now());
    if (reading.alert) {
      const audio = new Audio(reading.alert === 'chime' ? 'sounds/gadget-chime.mp3' : 'sounds/alerm.mp3');
      audio.volume = stream().timer.volume / 100;
      audio.play().catch(() => {});
      sendGadgets();
    }
  }, 500);

  /** タイマーの窓を閉じたら、終わりとみなして止め、最初に戻す（裏で進んで音が鳴らないように） */
  function stopTimerIfClosed() {
    if (open.has('timer')) return;
    reset(timer);
    sendGadgets();
  }

  async function timerAction(action) {
    // 窓を閉じたまま開始したときは、窓を出してから始める
    if (!open.has('timer') && (action === 'timer-toggle' || action === 'timer-start')) await setOpen('timer', true);
    if (!open.has('timer')) return;
    const now = Date.now();
    syncTimerOptions();
    if (action === 'timer-toggle') toggle(timer, now);
    else if (action === 'timer-reset') reset(timer);
    else if (action === 'timer-start') start(timer, now);
    else if (action === 'timer-pause') pause(timer, now);
    sendGadgets();
    syncs.forEach((sync) => sync());
  }

  // ---------- 窓の開け閉め ----------

  async function setOpen(kind, want) {
    const kinds = await api.toggle(kind, want);
    open.clear();
    kinds.forEach((k) => open.add(k));
    save({ stream: { ...stream(), open: [...open] } });
    stopTimerIfClosed();
    syncs.forEach((sync) => sync());
  }

  api.onClosed((kind) => {
    open.delete(kind);
    save({ stream: { ...stream(), open: [...open] } });
    stopTimerIfClosed();
    syncs.forEach((sync) => sync());
  });
  api.onTimerAction(timerAction);
  api.onHotkey((action) => {
    if (action === 'stream') setOpen('comments', !open.has('comments'));
    else onHotkey(action);
  });

  async function applyHotkeys() {
    const { enabled, keys } = stream().hotkeys;
    try {
      const failures = await api.applyHotkeys(enabled, keys);
      if (failures.length) setStatus(`ショートカットキーを登録できませんでした（ほかのアプリが使用中）：${failures.join('、')}`, true);
    } catch (error) {
      console.error('[Stream] ショートカットキーを登録できません', error);
    }
  }

  // ---------- 設定パネル ----------

  // 設定の部品（行・選択・数値・色・チェック）。add で今作っている項目の中へ足す
  function fieldMakers(add) {
    const row = (label, ...inputs) => {
      const node = el('div', 'rv-field');
      node.append(el('span', 'rv-field-label', label), ...inputs);
      add(node);
      return node;
    };
    const select = (sectionKey, key, options, label) => {
      const input = el('select');
      for (const [value, text] of options) input.appendChild(new Option(text, value));
      input.addEventListener('change', () => update(sectionKey, { [key]: input.value }));
      syncs.push(() => { input.value = stream()[sectionKey][key]; });
      return row(label, input);
    };
    const number = (sectionKey, key, min, max, label, unit) => {
      const input = el('input');
      input.type = 'number';
      input.min = String(min);
      input.max = String(max);
      input.addEventListener('change', () => update(sectionKey, { [key]: Number(input.value) }));
      syncs.push(() => { input.value = String(stream()[sectionKey][key]); });
      return row(label, input, ...(unit ? [el('span', 'rv-hint', unit)] : []));
    };
    const colorInput = (sectionKey, key, label, allowEmpty) => {
      const input = el('input');
      input.type = 'color';
      input.addEventListener('input', () => update(sectionKey, { [key]: input.value }));
      const extra = [];
      if (allowEmpty) {
        const clear = el('button', 'btn btn-small', '既定の色');
        clear.type = 'button';
        clear.addEventListener('click', () => update(sectionKey, { [key]: '' }));
        extra.push(clear);
      }
      syncs.push(() => { input.value = stream()[sectionKey][key] || '#000000'; });
      return row(label, input, ...extra);
    };
    const check = (sectionKey, key, label) => {
      const node = el('label', 'rv-field rv-check');
      const box = el('input');
      box.type = 'checkbox';
      box.addEventListener('change', () => update(sectionKey, { [key]: box.checked }));
      syncs.push(() => { box.checked = stream()[sectionKey][key]; });
      node.append(box, label);
      add(node);
      return node;
    };
    return { row, select, number, colorInput, check };
  }

  /**
   * 配信向けの窓の設定メニュー。⚙ の表示設定と同じく、ボタンの下に出る小さなメニュー。
   * @param {object} [options]
   * @param {string[]} [options.only] 入れる窓（省略ですべて）
   * @param {boolean} [options.single] 窓1つ分の設定だけを、見出しと一緒に最初から広げて出す
   *   （窓を出すボタンの横の ▾ から開く用）。複数のときは窓ごとに1行（右に「出す / 閉じる」）で、
   *   行を押すとその下に設定が広がる（一度に1つ）
   */
  function buildPanel({ only = null, single = false } = {}) {
    const menu = el('div', 'rv-menu rv-stream-menu');
    menu.hidden = true;
    const items = [];

    const item = (kind, label, hint, build) => {
      if (only && !only.includes(kind)) return;
      const box = el('div', 'rv-acc-item');
      if (single) {
        // 見出しだけを出して、設定は最初から広げておく
        const title = el('div', 'rv-acc-title', `${label}の設定`);
        const body = el('div', 'rv-acc-body');
        if (hint) body.appendChild(el('div', 'rv-hint rv-section-hint', hint));
        build(fieldMakers((node) => body.appendChild(node)), body);
        box.classList.add('open');
        box.append(title, body);
        menu.appendChild(box);
        return;
      }
      const head = el('div', 'rv-acc-head');
      const opener = el('button', 'rv-acc-open');
      opener.type = 'button';
      opener.append(el('i', 'fa-solid fa-chevron-right'), ` ${label}`);
      opener.title = `${label}の設定を広げる / たたむ`;
      head.appendChild(opener);
      if (kind) {
        const toggle = el('button', 'rv-btn rv-window-toggle');
        toggle.type = 'button';
        toggle.addEventListener('click', () => setOpen(kind, !open.has(kind)));
        syncs.push(() => {
          toggle.classList.toggle('on', open.has(kind));
          toggle.textContent = open.has(kind) ? '閉じる' : '出す';
          toggle.title = open.has(kind) ? `${label}の窓を閉じる` : `${label}の窓を出す`;
        });
        head.appendChild(toggle);
      }
      const body = el('div', 'rv-acc-body');
      body.hidden = true;
      if (hint) body.appendChild(el('div', 'rv-hint rv-section-hint', hint));
      build(fieldMakers((node) => body.appendChild(node)), body);
      opener.addEventListener('click', () => {
        const willOpen = body.hidden;
        for (const other of items) {
          other.body.hidden = true;
          other.box.classList.remove('open');
        }
        body.hidden = !willOpen;
        box.classList.toggle('open', willOpen);
      });
      box.append(head, body);
      menu.appendChild(box);
      items.push({ box, body });
    };

    item('telop', 'テロップ', '読み上げているレスを、声に合わせて出します。', ({ number, select, colorInput, check }) => {
      number('telop', 'fontSize', 12, 200, '文字の大きさ', 'px');
      select('telop', 'effect', EFFECTS, '装飾');
      // 選んだ装飾で効かない色・太さは出さない
      const uses = (what) => (s) => effectUses(s.telop.effect, what);
      showWhen(colorInput('telop', 'effectColor', '装飾の色', true), uses('effect'));
      showWhen(colorInput('telop', 'textColor', '文字の色'), uses('text'));
      showWhen(colorInput('telop', 'outlineColor', '縁取りの色'), uses('outline'));
      showWhen(number('telop', 'outlineWidth', 0, 20, '縁取りの太さ', 'px'), uses('width'));
      select('telop', 'background', BACKGROUNDS, '背景');
      showWhen(number('telop', 'bgTransparency', 0, 100, '背景の透明度', '%'), (s) => s.telop.background !== 'none');
      check('telop', 'titleBand', '左上にスレ名の帯を出す');
      const band = (s) => s.telop.titleBand;
      showWhen(colorInput('telop', 'titleBack', '帯の色'), band);
      showWhen(colorInput('telop', 'titleText', '帯の文字の色'), band);
      showWhen(check('telop', 'titleBorderOn', '帯に枠線を付ける'), band);
      showWhen(colorInput('telop', 'titleBorder', '帯の枠線の色'), (s) => s.telop.titleBand && s.telop.titleBorderOn);
      check('telop', 'instant', '瞬間表示（声に合わせず、すぐに全部出す）');
      number('telop', 'linger', 0, 60, '読み終えてから消すまで', '秒');
    });

    item('comments', '配信コメント', '届いたコメントだけを、背景が透けた窓に出します。', ({ select, number, check, colorInput }) => {
      select('comments', 'skin', SKINS, 'スキン');
      number('comments', 'fontSize', 10, 100, '文字の大きさ', 'px');
      colorInput('comments', 'textColor', '文字の色', true);
      showWhen(number('comments', 'bgTransparency', 0, 100, '背景の透明度', '%'), (s) => !BARE_SKINS.includes(s.comments.skin));
      number('comments', 'count', 1, 50, '出す数', '件まで');
      check('comments', 'showNumber', 'レス番号を出す');
      check('comments', 'showName', '名前を出す');
      check('comments', 'showTime', '時刻を出す');
      check('comments', 'slide', '新着をスライドして出す');
    });

    item('freeTelop', '自由テロップ', '「離席中」など、好きな文字を出します。', ({ number, select, colorInput }, body) => {
      const text = el('textarea');
      text.rows = 2;
      let typing;
      text.addEventListener('input', () => {
        clearTimeout(typing);
        typing = setTimeout(() => update('freeTelop', { text: text.value }), 300);
      });
      syncs.push(() => { if (document.activeElement !== text) text.value = stream().freeTelop.text; });
      const textRow = el('div', 'rv-field rv-block');
      textRow.append(el('span', 'rv-field-label', '文字'), text);
      body.appendChild(textRow);
      number('freeTelop', 'fontSize', 12, 200, '文字の大きさ', 'px');
      select('freeTelop', 'font', [['bundled', '源暎エムゴ（同梱）'], ['system', 'Windows の標準']], 'フォント');
      colorInput('freeTelop', 'textColor', '文字の色');
      colorInput('freeTelop', 'outlineColor', '縁取りの色');
      number('freeTelop', 'outlineWidth', 0, 20, '縁取りの太さ', 'px');
    });

    item('clock', '時計', '', ({ select }) => {
      select('clock', 'theme', [['dark', 'ダーク'], ['light', 'ライト']], '色');
    });

    item('timer', 'タイマー', 'タイマーの本体をクリックしても、開始・停止とリセットができます。', ({ row, select, number }, body) => {
      const controls = el('div', 'rv-field');
      for (const [action, label] of [['timer-toggle', '開始 / 停止'], ['timer-reset', 'リセット']]) {
        const button = el('button', 'btn btn-small', label);
        button.type = 'button';
        button.addEventListener('click', () => timerAction(action));
        controls.appendChild(button);
      }
      body.appendChild(controls);
      select('timer', 'mode', MODES, '種類');
      number('timer', 'countdownMin', 1, 600, 'カウントダウン', '分');
      number('timer', 'focusMin', 1, 180, 'ポモドーロの集中', '分');
      number('timer', 'breakMin', 1, 60, '休憩', '分');
      number('timer', 'longBreakMin', 1, 120, '長い休憩（4回ごと）', '分');
      const alarm = el('input');
      alarm.type = 'time';
      alarm.addEventListener('change', () => update('timer', { alarmAt: alarm.value }));
      syncs.push(() => { alarm.value = stream().timer.alarmAt; });
      row('アラームの時刻', alarm);
      select('timer', 'theme', [['dark', 'ダーク'], ['light', 'ライト']], '色');
      number('timer', 'volume', 0, 100, 'アラームとチャイムの音量', '%');
    });

    // どのメニューの下にも、OBS への取り込み方を短く添える
    menu.appendChild(el('div', 'rv-hint rv-stream-help', 'OBS では「ウィンドウキャプチャ」で、キャプチャ方法を「Windows 10 (1903以降)」にすると透過したまま取り込めます。窓の描かれている部分をクリックすると、移動・サイズのメニューが出ます。'));

    menu.sync = () => syncs.forEach((sync) => sync());
    // テロップの設定を開いている間は、テロップの窓に見本の文字を出し続ける（閉じたら消す）
    if (!only || only.includes('telop')) {
      new MutationObserver(() => {
        if (telopPreview === !menu.hidden) return;
        telopPreview = !menu.hidden;
        sendTelop();
      }).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
    }
    return menu;
  }

  /** ショートカットキーの設定（⚙ の一番下から開く） */
  function buildHotkeyPanel() {
    const panel = el('div', 'rv-panel');
    panel.hidden = true;
    const head = el('div', 'rv-panel-head');
    const close = el('button', 'rv-btn');
    close.type = 'button';
    close.title = '閉じる';
    close.appendChild(el('i', 'fa-solid fa-xmark'));
    close.addEventListener('click', () => { panel.hidden = true; });
    head.append(el('span', 'rv-title', 'ショートカットキー設定'), close);
    const body = el('div', 'rv-panel-body');
    panel.append(head, body);
    const { row } = fieldMakers((node) => body.appendChild(node));
    body.appendChild(el('div', 'rv-hint rv-section-hint', '有効にすると、ゲームなどほかの窓を使っているときも効きます。その代わり、登録したキーはほかのアプリには届かなくなります。'));
    const enabled = el('label', 'rv-field rv-check');
    const enabledBox = el('input');
    enabledBox.type = 'checkbox';
    enabledBox.addEventListener('change', () => {
      update('hotkeys', { enabled: enabledBox.checked });
      applyHotkeys();
    });
    syncs.push(() => { enabledBox.checked = stream().hotkeys.enabled; });
    enabled.append(enabledBox, 'ショートカットキーを使う');
    body.appendChild(enabled);
    for (const [action, label] of HOTKEY_LABELS) {
      const input = el('input', 'rv-hotkey');
      input.type = 'text';
      input.readOnly = true;
      input.placeholder = 'キーを押す（Backspace で解除）';
      input.addEventListener('keydown', (event) => {
        event.preventDefault();
        if (event.key === 'Backspace' || event.key === 'Delete') {
          setKey(action, '');
          return;
        }
        if (event.key === 'F12' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          setStatus('F12 だけは Windows が使うので登録できません。Ctrl などと組み合わせてください', true);
          return;
        }
        const accelerator = acceleratorFromEvent(event);
        if (accelerator) setKey(action, accelerator);
      });
      syncs.push(() => { input.value = stream().hotkeys.keys[action]; });
      row(label, input);
    }
    return panel;
  }

  function setKey(action, accelerator) {
    const hotkeys = stream().hotkeys;
    update('hotkeys', { keys: { ...hotkeys.keys, [action]: accelerator } });
    syncs.forEach((sync) => sync());
    applyHotkeys();
  }

  // ---------- レスビューワから ----------

  return {
    /** レス欄が別窓へ移るとき：こちらのタイマーを止める（別窓の側が引き継ぐ） */
    suspend() {
      suspended = true;
      reset(timer);
      telopPreview = false;
    },
    /** 別窓から戻ったとき */
    resume() {
      suspended = false;
      syncTimerOptions();
      sendAll();
    },
    buildPanel,
    buildHotkeyPanel,
    sync: () => syncs.forEach((sync) => sync()),

    /** 窓の開け閉め（レス欄のボタンから） */
    toggleWindow: (kind) => setOpen(kind, !open.has(kind)),
    isOpen: (kind) => open.has(kind),
    /** 窓が開いた・閉じたときなどに呼ぶ */
    onChange: (callback) => syncs.push(callback),

    /** 起動時：前回開いていた窓を開き直し、ショートカットキーを登録する */
    async start() {
      syncTimerOptions();
      sendAll();
      for (const kind of stream().open) await setOpen(kind, true);
      if (stream().hotkeys.enabled) applyHotkeys();
    },

    /** 読んでいないときも、左上の帯にスレ名を出しておく */
    setTelopTitle(title) {
      if (telop?.text || telop?.title === title) return;
      telop = { title, text: '', shown: 0 };
      sendTelop();
    },

    /** 読み始めたレスをテロップに出す（shown は声に合わせて増やす） */
    showTelop({ title, text, aa }) {
      clearTimeout(lingerTimer);
      telop = { title, text, aa, shown: 0 };
      sendTelop();
    },

    telopProgress(fraction) {
      if (!telop) return;
      const shown = Math.ceil(telop.text.length * fraction);
      if (shown === telop.shown) return;
      telop.shown = shown;
      sendTelop();
    },

    /** 読み終えたら、少しして消す */
    endTelop() {
      if (!telop) return;
      telop.shown = telop.text.length;
      sendTelop();
      clearTimeout(lingerTimer);
      lingerTimer = setTimeout(() => {
        telop = telop && { ...telop, text: '', shown: 0 };
        sendTelop();
      }, stream().telop.linger * 1000);
    },

    /** 配信コメントの窓に出すレス（最新が最後） */
    setComments(responses) {
      comments = responses.map((res) => ({
        key: `${res.sourceUrl || ''}#${res.sourceNumber ?? res.number}`,
        number: res.sourceNumber ?? res.number,
        name: res.name,
        id: res.id,
        time: splitDateTime(res.date).time,
        body: res.body
      }));
      sendComments();
    }
  };
}

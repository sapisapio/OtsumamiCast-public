// ===== レスビューワ =====
// メイン画面を上下に分け、掲示板のレスを既存のタブと同時に表示する。
// 掲示板の取得はメインプロセスが行うので、アプリ内（electronAPI.bbs がある）でだけ動く。

import { DEFAULT_PRONUNCIATIONS, parseRules, parseWords } from './speech-text.js';
import { Speaker } from './speaker.js';
import { createStreamControl } from './stream-panel.js';
import { el, iconButton } from './dom.js';
import { ResponseStore } from './response-store.js';
import { createResponseList } from './response-list.js';
import { createReadingQueue } from './reading-queue.js';
import { createSettingsController } from './settings-controller.js';
import { nextThreadTitle } from './thread-title.js';

const UPDATE_INTERVAL_MS = 10000;
const HIGHLIGHT_LINGER_MS = 10000;
const AUDIO_MODES = [['speech', '読み上げ'], ['sound', '着信音'], ['silent', '無音'], ['speechSound', '読み上げ＋着信音']];
const FIELD_LABELS = [['number', '番号'], ['name', '名前'], ['date', '日付'], ['time', '時刻'], ['id', 'ID']];

const api = window.electronAPI?.bbs;
const viewer = document.getElementById('resViewer');
const splitter = document.getElementById('resSplitter');
const workArea = document.getElementById('workArea');
// レス欄の別窓（res.html）で動いているか。別窓では窓いっぱいに出し、上下の分割は使わない
const windowMode = document.body.dataset.resWindow === '1';
// メイン画面のレス欄は、別窓が開いている間は休む（読み上げ・取得をしない）
let active = true;

let settings = null;
let thread = null;          // { url, title, count, threadStop }
let mode = 'empty';         // 'empty' | 'thread' | 'board'
let currentNumber = 0;
let updateTimer = null;
let updating = false;
let lastUpdated = null;
const responseStore = new ResponseStore();
const responsesByNumber = responseStore.byNumber;
let speaker = null;
let streamControl = null; // 配信向けの窓
let lingerTimer = null;
let rules = [];
let ngWords = [];
const els = {};

const { commentEls, clearList, appendResponses, showEmpty } = createResponseList({
  store: responseStore, getList: () => els.list, getThread: () => thread,
  getCurrentNumber: () => currentNumber, onClear: () => { currentNumber = 0; },
  onComments: (responses) => streamControl?.setComments(responses), onHidePopup: hidePopup
});
const { stopReading, readResponse, schedulePump, notifyNewResponses } = createReadingQueue({
  getSettings: () => settings, getThread: () => thread, getMode: () => mode,
  getCurrentNumber: () => currentNumber, getSpeaker: () => speaker, getStreamControl: () => streamControl,
  getRules: () => rules, getNgWords: () => ngWords, responsesByNumber, setCurrent,
  save: (patch) => save(patch), isActive: () => active,
  onFinished: () => {
    lingerTimer = setTimeout(() => commentEls.get(currentNumber)?.classList.remove('current'), HIGHLIGHT_LINGER_MS);
  }
});
const settingsController = createSettingsController({
  api, getSettings: () => settings, setSettings: (value) => { settings = value; }, apply,
  onError: (error) => {
    console.error('[ResViewer] 設定を保存できませんでした', error);
    setStatus('設定を保存できませんでした。保存先の状態を確認してください。', true);
  }
});

// ---------- 画面の組み立て ----------

function build() {
  const head = el('div', 'rv-head');
  const collapse = iconButton('collapse', 'fa-chevron-down', 'レス欄を畳む / 広げる');
  collapse.classList.add('rv-collapse');
  els.title = el('span', 'rv-title', 'レスビューワ');
  els.title.title = 'クリックで畳む / 広げる';
  els.count = el('span', 'rv-count');
  const tools = el('div', 'rv-tools');
  els.autoUpdate = iconButton('autoUpdate', 'fa-rotate', '自動更新 ON / OFF：新しいレスを取りに行く', '自動更新');
  els.autoAdvance = iconButton('autoAdvance', 'fa-forward', '自動送り ON / OFF：読み終えたら次のレスへ進む。OFF なら ⏩ やコメントのクリックで1つずつ読む', '自動送り');
  tools.append(els.autoUpdate, els.autoAdvance, iconButton('bottom', 'fa-angles-down', '最下部（最新のレス）へ移動'));
  const right = el('div', 'rv-tools rv-head-right');
  if (windowMode) {
    right.append(
      iconButton('menu', 'fa-gear', '表示設定・読み上げの設定・ショートカットキー設定'),
      iconButton('popin', 'fa-down-left-and-up-right-to-center', '本体に戻す（メイン画面のレス欄に戻します）')
    );
  } else {
    right.append(
      iconButton('swap', 'fa-arrows-up-down', 'レス欄とおつまみ側を上下に入れ替える'),
      iconButton('popout', 'fa-up-right-from-square', 'レス欄を別窓で開く（縦に広く使えます。閉じると本体に戻ります）'),
      iconButton('menu', 'fa-gear', '表示設定・読み上げの設定・ショートカットキー設定'),
      iconButton('hide', 'fa-xmark', 'レス欄を閉じる（タブ行の「レス」で戻せます）')
    );
  }
  head.append(collapse, els.title, els.count, tools, right);

  els.form = el('form', 'rv-url');
  els.input = el('input');
  els.input.type = 'text';
  els.input.placeholder = 'スレッドか板の URL を貼って Enter';
  els.input.spellcheck = false;
  const open = el('button', 'btn btn-small', '開く');
  open.type = 'submit';
  els.fastMode = el('select', 'rv-select rv-fast');
  els.fastMode.title = 'jpnkn の新着の受け取り方';
  els.fastMode.appendChild(new Option('Fastスレッド（標準）', 'fast')).title = 'Fast 配信で、このスレの新着をすぐに受け取る';
  els.fastMode.appendChild(new Option('Fast板全部', 'board')).title = '板の全スレの新着を届いた順に流す（過去のレスは出ない）';
  els.fastMode.appendChild(new Option('従来の方式', 'http')).title = '一定の間隔でスレを読み直す';
  els.fastMode.addEventListener('change', onFastModeChange);
  els.input.addEventListener('input', syncFastSelect);
  const threads = iconButton('threads', 'fa-list', 'この板のスレッド一覧から選ぶ（スレ立てもここから）', 'スレ選択');
  const playButtons = el('div', 'rv-tools rv-play-buttons');
  playButtons.append(
    iconButton('first', 'fa-backward-fast', '最初のレスを読む'),
    iconButton('prev', 'fa-backward-step', '前のレスを読む'),
    iconButton('stop', 'fa-stop', '停止（読み上げを止め、自動送りを OFF。自動更新は続く）'),
    iconButton('replay', 'fa-play', '今のレスをもう一度読む'),
    iconButton('next', 'fa-forward-step', '次のレスを読む'),
    iconButton('last', 'fa-forward-fast', '最新のレスを読む')
  );
  els.form.append(els.fastMode, els.input, open, threads, playButtons);
  els.form.addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'threads') onHeadClick(event);
    else if (act) playAction(act);
  });

  els.list = el('div', 'rv-list');
  els.list.tabIndex = 0;
  els.foot = el('div', 'rv-foot');
  els.status = el('span', 'rv-status');
  els.unread = el('span', 'rv-unread');
  els.unread.title = '自動送りが OFF の間に届いた、まだ読んでいないレスの数';
  els.fast = el('span', 'rv-fast-state');
  els.foot.append(els.fast, els.unread, els.status);
  els.menu = buildMenu();
  els.play = buildPlayRow();
  els.speech = buildSpeechPanel();
  els.post = buildPostPanel();
  els.hotkeys = streamControl.buildHotkeyPanel();

  viewer.replaceChildren(head, els.form, els.play, els.list, els.foot, els.menu, els.speech, els.post, els.hotkeys, ...popups.map(([menu]) => menu));

  // タブ行の右端に、閉じたレス欄を出し直すボタンを置く
  const tabs = document.querySelector('#tabArea .tabs');
  els.tabsToggle = el('button', 'rv-tabs-toggle', 'レス');
  els.tabsToggle.type = 'button';
  els.tabsToggle.title = 'レスビューワの表示 / 非表示';
  tabs?.appendChild(els.tabsToggle);

  head.addEventListener('click', onHeadClick);
  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    openUrl(els.input.value);
  });
  els.list.addEventListener('click', onListClick);
  els.list.addEventListener('mouseover', onListHover);
  els.list.addEventListener('mouseout', onListHoverEnd);
  els.list.addEventListener('scroll', hidePopup, { passive: true });
  els.tabsToggle.addEventListener('click', () => {
    // 別窓で開いているときは、その窓を前に出す
    if (settings.popped) window.electronAPI.resWindow.open().catch(() => {});
    else save({ hidden: !settings.hidden });
  });
  // メニューの外をクリックしたら閉じる（⚙ の表示設定と、配信向けの窓の設定）
  popups.push([els.menu, viewer.querySelector('[data-act="menu"]')]);
  document.addEventListener('mousedown', (event) => {
    for (const [menu, trigger] of popups) {
      if (!menu.hidden && !menu.contains(event.target) && !trigger?.contains(event.target)) menu.hidden = true;
    }
  });
  initSplitter();
}

function buildMenu() {
  const menu = el('div', 'rv-menu');
  menu.hidden = true;
  const add = (...nodes) => menu.append(...nodes);
  const check = (label, get, set) => {
    const row = el('label');
    const box = el('input');
    box.type = 'checkbox';
    row.append(box, label);
    box.addEventListener('change', () => set(box.checked));
    row.sync = () => { box.checked = get(); };
    add(row);
    return row;
  };
  const radio = (name, label, value, get, set) => {
    const row = el('label');
    const box = el('input');
    box.type = 'radio';
    box.name = name;
    row.append(box, label);
    box.addEventListener('change', () => { if (box.checked) set(value); });
    row.sync = () => { box.checked = get() === value; };
    add(row);
    return row;
  };
  const rows = [];
  add(el('div', 'rv-menu-title', 'レイアウト'));
  rows.push(radio('rv-layout', '1行（項目と本文を横並び）', 'one', () => settings.layout, (layout) => save({ layout })));
  rows.push(radio('rv-layout', '2行（項目の下に本文）', 'two', () => settings.layout, (layout) => save({ layout })));
  rows.push(check('レスの区切り線', () => settings.separators, (separators) => save({ separators })));
  add(el('hr'));
  add(el('div', 'rv-menu-title', '表示する項目'));
  for (const [key, label] of FIELD_LABELS) {
    rows.push(check(label, () => settings.fields[key], (on) => save({ fields: { ...settings.fields, [key]: on } })));
  }
  add(el('hr'));
  const size = el('div', 'rv-menu-row');
  const smaller = iconButton('smaller', 'fa-minus', '文字を小さく');
  const bigger = iconButton('bigger', 'fa-plus', '文字を大きく');
  const value = el('span');
  size.append('文字の大きさ', smaller, value, bigger);
  smaller.addEventListener('click', () => save({ fontSize: settings.fontSize - 1 }));
  bigger.addEventListener('click', () => save({ fontSize: settings.fontSize + 1 }));
  size.sync = () => { value.textContent = `${settings.fontSize}px`; };
  add(size);
  rows.push(size);
  add(el('hr'));
  add(el('div', 'rv-menu-title', 'レス欄の位置'));
  rows.push(radio('rv-position', '上', 'top', () => settings.position, (position) => save({ position })));
  rows.push(radio('rv-position', '下', 'bottom', () => settings.position, (position) => save({ position })));
  rows.push(check('タブ側を畳む（レスだけを表示）', () => settings.collapsed === 'tabs', (on) => save({ collapsed: on ? 'tabs' : '' })));
  add(el('hr'));
  rows.push(check('起動時に前回のスレを開く', () => settings.openLast, (openLast) => save({ openLast })));
  add(el('hr'));
  const speech = el('label', '', '読み上げの設定…');
  speech.addEventListener('click', () => {
    menu.hidden = true;
    els.speech.hidden = false;
  });
  add(speech);
  add(el('hr'));
  const hotkeys = el('label', '', 'ショートカットキー設定…');
  hotkeys.addEventListener('click', () => {
    menu.hidden = true;
    els.hotkeys.hidden = false;
  });
  add(hotkeys);
  menu.sync = () => rows.forEach((row) => row.sync());
  return menu;
}

// ---------- 読み上げの操作行 ----------

/** 開いているメニュー（設定のポップアップ）と、それを開くボタン。外をクリックしたら閉じる */
const popups = [];

/** ポップアップを開く（ほかのポップアップは閉じる） */
function togglePopup(menu, button) {
  const wasHidden = menu.hidden;
  for (const [other] of popups) other.hidden = true;
  if (wasHidden) {
    if (typeof menu.sync === 'function') menu.sync();
    showMenu(button, menu);
  }
}

/**
 * 窓を出すボタンと、その設定を開く ▾ をつなげた1組のボタン。
 * ▾ は左の項目の設定だと分かるよう、同じ枠の中に区切り線で並べる
 */
function windowButton(kind, label, icon, title, popup) {
  const group = el('div', 'rv-split');
  const main = el('button', 'rv-btn rv-split-main');
  main.type = 'button';
  main.title = title;
  main.append(el('i', `fa-solid ${icon}`), ` ${label}`);
  const caret = el('button', 'rv-btn rv-split-caret');
  caret.type = 'button';
  caret.title = `${label}の設定`;
  caret.appendChild(el('i', 'fa-solid fa-caret-down'));
  group.append(main, caret);
  main.addEventListener('click', () => streamControl.toggleWindow(kind));
  caret.addEventListener('click', () => togglePopup(popup, group));
  streamControl.onChange(() => group.classList.toggle('on', streamControl.isOpen(kind)));
  popups.push([popup, group]);
  return group;
}

function buildPlayRow() {
  const row = el('div', 'rv-play');
  els.audioMode = el('select', 'rv-select');
  els.audioMode.title = '読み上げ方法：新しいレスの知らせ方（読み上げ＋着信音は、鳴り終わってから読む）';
  for (const [value, label] of AUDIO_MODES) els.audioMode.appendChild(new Option(label, value));
  els.audioMode.addEventListener('change', () => {
    stopReading(false);
    save({ audioMode: els.audioMode.value });
  });

  els.voice = el('select', 'rv-select rv-voice');
  els.voice.title = '声（VOICEVOX / AivisSpeech は起動しておくと一覧に出ます）';
  // 一覧を開くたびに取り直すので、あとから起動したエンジンも出る
  els.voice.addEventListener('mousedown', () => refreshVoices());
  els.voice.addEventListener('change', () => save({ voice: els.voice.value }));

  els.volume = el('input', 'rv-volume');
  els.volume.type = 'range';
  els.volume.min = '0';
  els.volume.max = '100';
  els.volume.title = '読み上げの音量';
  els.volume.addEventListener('change', () => save({ volume: Number(els.volume.value) }));

  // 配信向けの窓（OBS で取り込む）。左で出す / 閉じる、右の ▾ でその設定
  const windows = el('div', 'rv-window-buttons');
  windows.append(
    windowButton('telop', 'テロップ', 'fa-closed-captioning', 'テロップの窓を出す / 閉じる（OBS で取り込む）',
      streamControl.buildPanel({ only: ['telop'], single: true })),
    windowButton('comments', 'コメント', 'fa-comments', '配信コメントの窓を出す / 閉じる（OBS で取り込む）',
      streamControl.buildPanel({ only: ['comments'], single: true })),
    windowButton('clock', '時計', 'fa-clock', '時計の窓を出す / 閉じる（OBS で取り込む）',
      streamControl.buildPanel({ only: ['clock'], single: true })),
    windowButton('timer', 'タイマー', 'fa-stopwatch', 'タイマーの窓を出す / 閉じる（OBS で取り込む）',
      streamControl.buildPanel({ only: ['timer'], single: true })),
    windowButton('freeTelop', '自由テロップ', 'fa-font', '自由テロップの窓を出す / 閉じる（「離席中」など好きな文字）',
      streamControl.buildPanel({ only: ['freeTelop'], single: true }))
  );
  row.append(els.audioMode, els.voice, els.volume, windows);
  return row;
}

/** 読み上げの操作（ボタンとショートカットキー） */
function playAction(act) {
  if (!act || mode !== 'thread') {
    if (act === 'autoAdvance') save({ autoAdvance: !settings.autoAdvance });
    return;
  }
  const count = thread.count;
  switch (act) {
    case 'autoAdvance':
      save({ autoAdvance: !settings.autoAdvance });
      if (settings.autoAdvance) schedulePump();
      break;
    case 'first': readResponse(1); break;
    case 'prev': readResponse(Math.max(1, currentNumber - 1)); break;
    case 'stop': stopReading(true); break;
    case 'replay': readResponse(Math.max(1, Math.min(currentNumber, count))); break;
    case 'next': readResponse(Math.min(count, currentNumber + 1)); break;
    case 'last': readResponse(count); break;
    default: break;
  }
}

// ---------- 読み上げの設定 ----------

function buildSpeechPanel() {
  const panel = el('div', 'rv-panel');
  panel.hidden = true;
  const head = el('div', 'rv-panel-head');
  const close = iconButton('close', 'fa-xmark', '閉じる');
  close.addEventListener('click', () => { panel.hidden = true; });
  head.append(el('span', 'rv-title', '読み上げの設定'), close);
  const body = el('div', 'rv-panel-body');
  const syncs = [];

  const field = (label, input, hint) => {
    const row = el('div', 'rv-field');
    row.append(el('span', 'rv-field-label', label), input);
    if (hint) row.appendChild(el('span', 'rv-hint', hint));
    body.appendChild(row);
  };
  const number = (key, min, max, label, hint) => {
    const input = el('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.addEventListener('change', () => save({ [key]: Number(input.value) }));
    syncs.push(() => { input.value = String(settings[key]); });
    field(label, input, hint);
  };
  const range = (key, min, max, label) => {
    const input = el('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    const value = el('span', 'rv-hint');
    input.addEventListener('input', () => { value.textContent = input.value; });
    input.addEventListener('change', () => save({ [key]: Number(input.value) }));
    syncs.push(() => { input.value = String(settings[key]); value.textContent = String(settings[key]); });
    field(label, input);
    input.after(value);
  };
  const toggle = (key, label) => {
    const row = el('label', 'rv-field rv-check');
    const box = el('input');
    box.type = 'checkbox';
    box.addEventListener('change', () => save({ [key]: box.checked }));
    syncs.push(() => { box.checked = settings[key]; });
    row.append(box, label);
    body.appendChild(row);
  };
  const area = (key, label, hint, fallback) => {
    const input = el('textarea');
    input.rows = 6;
    input.spellcheck = false;
    let timer;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => save({ [key]: input.value }), 600);
    });
    syncs.push(() => { if (document.activeElement !== input) input.value = settings[key] ?? fallback; });
    const block = el('div', 'rv-field rv-block');
    block.append(el('span', 'rv-field-label', label), input, el('span', 'rv-hint', hint));
    body.appendChild(block);
    return input;
  };

  range('rate', -10, 10, '速さ');
  toggle('speakNumber', 'レス番号を読む（「レス12」）');
  number('maxChars', 10, 1000, '長文の上限', '文字を超えたら「以下省略」');
  number('aaLength', 20, 5000, 'AA とみなす長さ', '文字以上、または AA によく出る文字を含むとき');
  const aa = el('input');
  aa.type = 'text';
  aa.addEventListener('change', () => save({ aaText: aa.value }));
  syncs.push(() => { aa.value = settings.aaText; });
  field('AA のときの読み', aa);

  const sound = el('select');
  for (const name of ['sound1', 'sound2', 'sound3']) sound.appendChild(new Option(name.replace('sound', '着信音 '), name));
  sound.addEventListener('change', () => {
    save({ sound: sound.value });
    playSound(sound.value, settings.soundVolume);
  });
  syncs.push(() => { sound.value = settings.sound; });
  field('着信音', sound);
  range('soundVolume', 0, 100, '着信音の音量');

  const rulesInput = area('pronunciations', '読み替え', '1行に「単語/読み」。単語は正規表現。末尾に /i を付けると大文字小文字を区別しない', DEFAULT_PRONUNCIATIONS);
  const reset = el('button', 'btn btn-small', '読み替えを既定に戻す');
  reset.type = 'button';
  reset.addEventListener('click', () => {
    rulesInput.value = DEFAULT_PRONUNCIATIONS;
    save({ pronunciations: null });
  });
  body.appendChild(reset);
  area('ngWords', 'NG ワード', '1行に1つ。含むレスは「(NG Word)」とだけ読む', '');

  panel.append(head, body);
  panel.sync = () => syncs.forEach((sync) => sync());
  return panel;
}

// ---------- 設定の反映 ----------

function save(patch) {
  return settingsController.save(patch);
}

/** 見た目を変えても、見ていたレスの位置がずれないようにする */
function keepScrollPosition(change) {
  const list = els.list;
  if (!list.clientHeight) return change();
  const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 30;
  const top = list.getBoundingClientRect().top;
  const anchor = [...commentEls.values()].find((node) => node.getBoundingClientRect().bottom > top);
  const offset = anchor ? anchor.getBoundingClientRect().top - top : 0;
  change();
  if (atBottom) list.scrollTop = list.scrollHeight;
  else if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - top - offset;
}

function apply() {
  keepScrollPosition(applyNow);
  els.menu.sync();
  els.speech.sync();
  streamControl.sync();
  rules = parseRules(settings.pronunciations ?? DEFAULT_PRONUNCIATIONS);
  ngWords = parseWords(settings.ngWords);
  els.audioMode.value = settings.audioMode;
  els.volume.value = String(settings.volume);
  els.autoAdvance.classList.toggle('on', settings.autoAdvance);
  const speaks = wantsSpeech();
  els.voice.disabled = !speaks;
  els.volume.disabled = !speaks;
  syncVoiceSelect();
  syncFastSelect();
  updateUnread();
  scheduleUpdate();
}

function wantsSpeech() {
  return settings.audioMode === 'speech' || settings.audioMode === 'speechSound';
}

function applyNow() {
  const visible = windowMode || (!settings.hidden && !settings.popped);
  viewer.hidden = !visible;
  if (splitter) splitter.hidden = !visible || settings.collapsed !== '';
  document.body.classList.toggle('res-split', visible && !windowMode);
  document.body.classList.toggle('res-bottom', settings.position === 'bottom');
  document.body.classList.toggle('res-tabs-collapsed', visible && settings.collapsed === 'tabs');
  viewer.classList.toggle('collapsed', settings.collapsed === 'res');
  viewer.style.setProperty('--rv-basis', `${Math.round(settings.ratio * 1000) / 10}%`);
  els.tabsToggle.classList.toggle('on', visible || settings.popped);
  els.tabsToggle.title = settings.popped ? 'レス欄は別窓で開いています（押すと前に出します）' : 'レスビューワの表示 / 非表示';
  els.autoUpdate.classList.toggle('on', settings.autoUpdate);

  const list = els.list;
  list.classList.toggle('one-line', settings.layout === 'one');
  list.classList.toggle('two-line', settings.layout === 'two');
  list.classList.toggle('no-lines', !settings.separators);
  let anyField = false;
  for (const [key] of FIELD_LABELS) {
    list.classList.toggle(`show-${key}`, settings.fields[key]);
    anyField = anyField || settings.fields[key];
  }
  list.classList.toggle('no-fields', !anyField);
  viewer.style.setProperty('--rv-font', `${settings.fontSize}px`);
}

// ---------- 上下の分割 ----------

function initSplitter() {
  if (!splitter) return;
  let dragging = false;
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add('dragging');
    event.preventDefault();
  });
  splitter.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const rect = workArea.getBoundingClientRect();
    const usable = rect.height - splitter.offsetHeight;
    if (usable <= 0) return;
    const offset = settings.position === 'bottom' ? rect.bottom - event.clientY : event.clientY - rect.top;
    settings.ratio = Math.max(0.1, Math.min(0.9, offset / usable));
    viewer.style.setProperty('--rv-basis', `${Math.round(settings.ratio * 1000) / 10}%`);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove('dragging');
    save({ ratio: settings.ratio });
  };
  splitter.addEventListener('pointerup', end);
  splitter.addEventListener('pointercancel', end);
  splitter.addEventListener('dblclick', () => save({ ratio: 0.5 }));
}

// ---------- 操作 ----------

function onHeadClick(event) {
  const button = event.target.closest('[data-act]');
  const act = button?.dataset.act || (event.target === els.title ? 'collapse' : null);
  switch (act) {
    case 'collapse':
      save({ collapsed: settings.collapsed === 'res' ? '' : 'res' });
      break;
    case 'tabs':
      save({ collapsed: settings.collapsed === 'tabs' ? '' : 'tabs' });
      break;
    case 'autoAdvance':
      playAction('autoAdvance');
      break;
    case 'autoUpdate':
      save({ autoUpdate: !settings.autoUpdate });
      // 自動更新を切ると Fast の受信も止める
      api.setLive(settings.autoUpdate).then((info) => showFastState(info?.fast ?? null)).catch(() => {});
      break;
    case 'bottom':
      if (mode !== 'thread') break;
      els.list.scrollTop = els.list.scrollHeight;
      break;
    case 'threads':
      if (thread?.feed) setStatus('Fast板全部では、各コメントの元スレへのリンクからスレを開いてください');
      else if (thread) openUrl(thread.boardUrl);
      else setStatus('スレッドを開くと、その板のスレッド一覧を出せます');
      break;
    case 'swap':
      save({ position: settings.position === 'bottom' ? 'top' : 'bottom' });
      break;
    case 'menu':
      togglePopup(els.menu, button);
      break;
    case 'hide':
      save({ hidden: true });
      break;
    case 'popout':
      popOut();
      break;
    case 'popin':
      popIn();
      break;
    default:
      break;
  }
}

/** 表示設定はレス欄の外にはみ出してよいので、窓に対して位置を決める */
function showMenu(button, menu = els.menu) {
  menu.hidden = false;
  const rect = button.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - 8;
  const above = rect.top - 8;
  const openUp = below < Math.min(menu.scrollHeight, 320) && above > below;
  menu.style.maxHeight = `${Math.max(120, openUp ? above : below)}px`;
  // ボタンの右端にそろえ、窓の左右からははみ出さない
  const width = menu.offsetWidth;
  menu.style.right = '';
  menu.style.left = `${Math.max(4, Math.min(rect.right - width, window.innerWidth - width - 4))}px`;
  menu.style.top = openUp ? '' : `${rect.bottom + 2}px`;
  menu.style.bottom = openUp ? `${window.innerHeight - rect.top + 2}px` : '';
}

function onListClick(event) {
  // ドラッグ選択の終点がリンクでも、ブラウザや読み上げを起動しない。
  if (String(window.getSelection?.() || '').length) { event.preventDefault(); return; }
  const link = event.target.closest('a');
  if (link) {
    event.preventDefault();
    if (link.dataset.href) {
      window.electronAPI.openExternal(link.dataset.href).catch(() => {});
    } else if (link.dataset.from) {
      jumpTo(Number(link.dataset.from));
    } else if (link.dataset.thread) {
      openUrl(link.dataset.thread);
    }
    return;
  }
  const number = event.target.closest('button.number');
  const comment = number?.closest('.comment');
  // 本文は選択用に空け、レス番号のボタンからだけ読み始める。
  if (comment) readResponse(Number(comment.dataset.n), false);
}

function jumpTo(number) {
  const target = commentEls.get(number);
  if (!target) return;
  target.scrollIntoView({ block: 'center' });
  target.classList.remove('flash');
  void target.offsetWidth;
  target.classList.add('flash');
}

/** 今のレス（最後に読み始めたレス）。読み上げはこの次から進む */
function setCurrent(number, follow) {
  clearTimeout(lingerTimer);
  commentEls.get(currentNumber)?.classList.remove('current');
  currentNumber = number;
  updateUnread();
  const node = commentEls.get(number);
  if (!node) return;
  node.classList.add('current');
  if (follow) node.scrollIntoView({ block: 'nearest' });
  viewer.dispatchEvent(new CustomEvent('res-current', { detail: { number } }));
  api.setCurrent?.({ url: thread?.url, number });
}

// ---------- 読み上げ ----------

function updateUnread() {
  if (!els.unread) return;
  const unread = mode === 'thread' && !settings.autoAdvance ? Math.max(0, thread.count - currentNumber) : 0;
  els.unread.textContent = unread ? `未読 ${unread}` : '';
}

async function refreshVoices() {
  if (!speaker) return;
  try {
    await speaker.refreshVoices();
    syncVoiceSelect();
  } catch (error) {
    console.error('[ResViewer] 声の一覧を更新できませんでした', error);
  }
}

function syncVoiceSelect() {
  if (!speaker) return;
  const select = els.voice;
  const chosen = speaker.resolve(settings.voice);
  const ids = speaker.voices.map((v) => v.id);
  // 保存した声のエンジンがまだ起動していなくても、選択は残しておく
  if (settings.voice && !ids.includes(settings.voice)) ids.unshift(settings.voice);
  const signature = ids.join('\n');
  if (select.dataset.signature !== signature) {
    select.replaceChildren(...ids.map((id) => {
      const voice = speaker.voices.find((v) => v.id === id);
      return new Option(voice ? voice.label : `${id.split(':')[0]}（起動していません）`, id);
    }));
    select.dataset.signature = signature;
  }
  select.value = settings.voice && ids.includes(settings.voice) ? settings.voice : chosen?.id || '';
}

// ---------- アンカーのポップアップ ----------

let popup = null;
function onListHover(event) {
  const link = event.target.closest('a[data-from]');
  if (!link) return;
  const from = Number(link.dataset.from);
  const to = Number(link.dataset.to);
  const box = el('div', `rv-popup rv-list ${[...els.list.classList].filter((c) => c !== 'rv-list').join(' ')}`);
  for (let n = from; n <= to; n++) {
    const source = commentEls.get(n);
    if (source) {
      const copy = source.cloneNode(true);
      copy.classList.remove('current', 'flash');
      box.appendChild(copy);
    }
  }
  if (!box.childNodes.length) return;
  hidePopup();
  popup = box;
  viewer.appendChild(box);
  const rect = link.getBoundingClientRect();
  const height = box.offsetHeight;
  const top = rect.bottom + 4 + height > window.innerHeight ? Math.max(4, rect.top - height - 4) : rect.bottom + 4;
  box.style.top = `${top}px`;
  box.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - box.offsetWidth - 12))}px`;
}

function onListHoverEnd(event) {
  if (event.target.closest('a[data-from]')) hidePopup();
}

function hidePopup() {
  popup?.remove();
  popup = null;
}

// ---------- レスの描画 ----------

function showThreadList(result) {
  mode = 'board';
  stopTimer();
  stopReading(false);
  clearList();
  setTitle('スレッド一覧', result.boardUrl);
  els.count.textContent = `${result.threads.length}件`;
  boardUrl = result.boardUrl;
  const fragment = document.createDocumentFragment();
  // 一覧の上に、スレ立てと一覧の取り直し
  const tools = el('div', 'rv-thread-tools');
  const create = el('button', 'btn btn-small', 'スレ立て');
  create.type = 'button';
  create.addEventListener('click', () => openPostPanel());
  const reload = el('button', 'btn btn-small', '一覧を更新');
  reload.type = 'button';
  reload.addEventListener('click', () => openUrl(result.boardUrl));
  tools.append(create, reload);
  fragment.appendChild(tools);
  for (const item of result.threads) {
    const row = el('a', 'rv-thread');
    row.href = '#';
    row.dataset.thread = item.url;
    row.append(el('span', 'rv-thread-title', item.title), el('span', 'rv-thread-count', String(item.count)));
    fragment.appendChild(row);
  }
  els.list.appendChild(fragment);
  els.list.scrollTop = 0;
  setStatus(thread ? 'スレを選ぶと開きます（自動更新は止めています）' : 'スレを選ぶと開きます');
}

// ---------- スレ立て ----------

let boardUrl = null; // スレッド一覧を出している板

function buildPostPanel() {
  const panel = el('div', 'rv-panel');
  panel.hidden = true;
  const head = el('div', 'rv-panel-head');
  const close = iconButton('close', 'fa-xmark', '閉じる');
  close.addEventListener('click', () => { panel.hidden = true; });
  els.postBoard = el('span', 'rv-title', 'スレッドを立てる');
  head.append(els.postBoard, close);
  const body = el('div', 'rv-panel-body');
  const field = (label, input) => {
    const row = el('div', 'rv-field');
    row.append(el('span', 'rv-field-label', label), input);
    body.appendChild(row);
    return input;
  };
  const text = (max) => {
    const input = el('input');
    input.type = 'text';
    input.maxLength = max;
    return input;
  };
  els.postTitle = field('スレタイ', text(100));
  // 前のスレタイに数字が無いとき（ネタのスレタイ）は、押すとそのまま入るボタンを出す
  els.postPrevious = el('button', 'btn btn-small rv-post-previous');
  els.postPrevious.type = 'button';
  els.postPrevious.hidden = true;
  els.postPrevious.addEventListener('click', () => {
    els.postTitle.value = els.postPrevious.dataset.title || '';
    els.postTitle.focus();
  });
  const previousRow = el('div', 'rv-field rv-post-previous-row');
  previousRow.append(el('span', 'rv-field-label', ''), els.postPrevious);
  body.appendChild(previousRow);
  els.postName = field('名前', text(64));
  els.postMail = field('メール', text(64));
  els.postBody = el('textarea');
  els.postBody.rows = 8;
  els.postBody.maxLength = 4000;
  const block = el('div', 'rv-field rv-block');
  block.append(el('span', 'rv-field-label', '本文'), els.postBody);
  body.appendChild(block);
  els.postStatus = el('div', 'rv-hint');
  const actions = el('div', 'rv-field');
  els.postSubmit = el('button', 'btn btn-primary', 'スレッドを立てる');
  els.postSubmit.type = 'button';
  els.postSubmit.addEventListener('click', submitPost);
  const cancel = el('button', 'btn btn-small', 'キャンセル');
  cancel.type = 'button';
  cancel.addEventListener('click', () => { panel.hidden = true; });
  actions.append(els.postSubmit, cancel);
  body.append(actions, els.postStatus, el('div', 'rv-hint', '書き込みは掲示板のルールに従ってください。立てたスレはすぐに開きます。'));
  panel.append(head, body);
  return panel;
}

function openPostPanel() {
  if (!boardUrl) return;
  els.postBoard.textContent = `スレッドを立てる — ${boardUrl}`;
  els.postName.value = settings.postName;
  els.postMail.value = settings.postMail;
  els.postStatus.textContent = '';
  els.postStatus.classList.remove('error');
  fillPostTitle();
  els.post.hidden = false;
  els.postTitle.focus();
  if (els.postTitle.value) els.postTitle.select();
}

/** 直近のスレタイ（このアプリで最後に立てたもの。無ければ最後に開いていたスレ）から下書きを入れる */
function fillPostTitle() {
  const previous = settings.postLastTitle || (thread && !thread.feed ? String(thread.title || '') : '');
  const next = nextThreadTitle(previous);
  // 打ちかけのスレタイは消さない
  if (next && !els.postTitle.value.trim()) els.postTitle.value = next;
  const offer = !next && !!previous.trim();
  els.postPrevious.hidden = !offer;
  els.postPrevious.parentElement.hidden = !offer;
  els.postPrevious.dataset.title = offer ? previous : '';
  els.postPrevious.textContent = offer ? `前回：${previous}` : '';
  els.postPrevious.title = offer ? '押すと前回のスレタイをそのまま入れます' : '';
}

async function submitPost() {
  const input = {
    boardUrl,
    title: els.postTitle.value,
    name: els.postName.value,
    mail: els.postMail.value,
    body: els.postBody.value
  };
  if (!input.title.trim() || !input.body.trim()) {
    els.postStatus.textContent = 'スレタイと本文を入れてください';
    els.postStatus.classList.add('error');
    return;
  }
  // 名前とメールは次回も使う
  save({ postName: input.name, postMail: input.mail });
  els.postSubmit.disabled = true;
  els.postStatus.classList.remove('error');
  els.postStatus.textContent = '送っています…';
  try {
    const result = await api.postThread(input);
    if (!result.ok) {
      els.postStatus.textContent = `立てられませんでした：${result.message || ''}`;
      els.postStatus.classList.add('error');
      return;
    }
    // 次のスレ立てで「前のスレタイ＋1」を入れるために覚えておく
    save({ postLastTitle: input.title });
    els.postTitle.value = '';
    els.postBody.value = '';
    els.post.hidden = true;
    if (result.threadUrl) {
      setStatus('スレッドを立てました');
      openUrl(result.threadUrl);
    } else {
      setStatus('スレッドを立てました（一覧に出るまで少しかかることがあります）');
      openUrl(boardUrl);
    }
  } catch (error) {
    els.postStatus.textContent = `立てられませんでした：${cleanError(error)}`;
    els.postStatus.classList.add('error');
  } finally {
    els.postSubmit.disabled = false;
  }
}

const TITLE_CHARS = 20;

/** 見出しのスレタイは最初の20文字ほどにし、全体はマウスを乗せたときに出す */
function setTitle(text, url) {
  const value = String(text || url || '');
  els.title.textContent = [...value].length > TITLE_CHARS ? `${[...value].slice(0, TITLE_CHARS).join('')}…` : value;
  els.title.title = url ? `${value}\n${url}` : value;
}

function showThreadInfo() {
  setTitle(thread.title, thread.url);
  els.count.textContent = thread.feed ? `${commentEls.size}件` : `${thread.count}/${thread.threadStop}`;
  streamControl.setTelopTitle(thread.feed ? thread.title : `${thread.title} [${currentNumber}/${thread.count}]`);
  showFastState(thread.fast);
}

function showFastState(fast) {
  if (!active) return;
  if (fast !== undefined && thread) thread.fast = fast;
  const state = thread?.fast;
  els.fast.textContent = state ? state.text : '';
  els.fast.classList.toggle('on', !!state?.connected);
  syncFastSelect();
}

function isJpnkn(text) {
  const value = String(text || '').trim();
  return /^https?:\/\/bbs\.jpnkn\.com\//i.test(value) || (settings.fastMode === 'board' && /^[A-Za-z0-9_-]+$/.test(value));
}

/** 受け取り方の欄は jpnkn のときだけ出す */
function syncFastSelect() {
  els.fastMode.value = settings.fastMode;
  els.fastMode.hidden = !(isJpnkn(els.input.value) || isJpnkn(thread?.url));
  els.input.placeholder = settings.fastMode === 'board'
    ? 'jpnkn の板 ID・板の URL（板全部の新着）、またはスレッドの URL'
    : 'スレッドか板の URL を貼って Enter';
}

function onFastModeChange() {
  save({ fastMode: els.fastMode.value });
  // jpnkn を開いているなら、その場で受け取り方を切り替える
  const target = els.input.value.trim() || thread?.url;
  if (isJpnkn(target)) openUrl(target);
}

/** Fast で届いたレス */
function onPush(payload) {
  if (!active) return;
  if (mode !== 'thread' || !thread || payload.info.url !== thread.url) return;
  const before = commentEls.size;
  thread = payload.info;
  appendResponses(payload.responses);
  showThreadInfo();
  if (commentEls.size > before || thread.feed) {
    lastUpdated = new Date();
    setStatus(`${stamp(lastUpdated)} Fast で受信`);
    notifyNewResponses();
    viewer.dispatchEvent(new CustomEvent('res-added', { detail: { responses: payload.responses } }));
  }
}

// ---------- 取得 ----------

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle('error', isError);
}

function stamp(date) {
  return date.toLocaleTimeString('ja-JP', { hour12: false });
}

async function openUrl(url) {
  const text = String(url || '').trim();
  if (!text) return;
  els.input.value = text;
  stopTimer();
  setStatus('読み込み中…');
  updating = true;
  try {
    const result = await api.open(text);
    if (result.kind === 'board') {
      showThreadList(result);
      return;
    }
    stopReading(false);
    mode = 'thread';
    thread = result.info;
    els.input.value = thread.url;
    clearList();
    appendResponses(result.responses);
    if (!result.responses.length) {
      showEmpty(thread.feed ? '板の新着を待っています。どのスレに書き込まれても、ここに届いた順に並びます。' : 'まだレスがありません');
    }
    // 開いたときは過去のレスを読まず、最新のレスから始める
    setCurrent(thread.count, false);
    els.list.scrollTop = els.list.scrollHeight;
    showThreadInfo();
    lastUpdated = new Date();
    setStatus(`${stamp(lastUpdated)} 読み込みました`);
  } catch (error) {
    setStatus(cleanError(error), true);
  } finally {
    updating = false;
    scheduleUpdate();
  }
}

async function update() {
  if (!active || updating || mode !== 'thread') return;
  updating = true;
  try {
    const result = await api.update();
    if (!result) return;
    const before = thread.count;
    thread = result.info;
    if (result.reset) {
      // 途中のレスが消されたので全部描き直す。今のレスの位置は保つ
      const keep = currentNumber;
      const top = els.list.scrollTop;
      clearList();
      appendResponses(result.responses);
      els.list.scrollTop = top;
      setCurrent(Math.min(keep, thread.count), false);
    } else {
      appendResponses(result.responses);
    }
    showThreadInfo();
    lastUpdated = new Date();
    const added = thread.count - before;
    const full = thread.threadStop && thread.count >= thread.threadStop ? ' — スレが埋まりました' : '';
    if (added > 0 || !thread.fast?.connected) setStatus(`${stamp(lastUpdated)} 更新${added > 0 ? `（新着 ${added}）` : ''}${full}`);
    if (added > 0) {
      notifyNewResponses();
      viewer.dispatchEvent(new CustomEvent('res-added', { detail: { responses: result.reset ? result.responses.slice(before) : result.responses } }));
    }
  } catch (error) {
    setStatus(`${stamp(new Date())} ${cleanError(error)}（次の更新で再試行します）`, true);
  } finally {
    updating = false;
    scheduleUpdate();
  }
}

function cleanError(error) {
  return String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function stopTimer() {
  clearTimeout(updateTimer);
  updateTimer = null;
}

function scheduleUpdate() {
  stopTimer();
  if (!active || !settings?.autoUpdate || mode !== 'thread' || updating) return;
  updateTimer = setTimeout(update, UPDATE_INTERVAL_MS);
}

// ---------- 起動 ----------

async function start() {
  if (!api || !viewer || (!windowMode && (!splitter || !workArea))) return;
  try {
    settingsController.replace(await api.getSettings());
  } catch (error) {
    console.error('[ResViewer] 設定を読み込めませんでした', error);
    return;
  }
  speaker = new Speaker(api, (message) => setStatus(message, true));
  streamControl = createStreamControl({
    api: window.electronAPI.stream,
    getSettings: () => settings,
    save,
    onHotkey: playAction,
    setStatus
  });
  build();
  apply();
  refreshVoices();
  streamControl.start();
  window.speechSynthesis?.addEventListener('voiceschanged', () => refreshVoices());
  api.onSettingsError((message) => setStatus(message, true));
  api.onPush(onPush);
  api.onFastState(showFastState);
  // Fast で番号が飛んだら、すぐ HTTP で取り直す
  api.onRecover(() => {
    if (!active) return;
    stopTimer();
    update();
  });
  showEmpty('スレッドの URL（したらば・jpnkn など）を上の欄に貼って Enter を押すと、ここにレスが出ます。\n板の URL を入れると、スレッド一覧を出します。');
  if (!windowMode) {
    // 別窓を閉じたら、メイン画面のレス欄に戻って、見ていたスレを開き直す
    window.electronAPI.resWindow.onClosed(resumeHere);
    if (settings.popped) {
      suspendHere();
      return;
    }
  }
  // 別窓は、本体から移ってきたときも見ていたスレの続きを開く
  if ((settings.openLast || windowMode) && settings.lastUrl) openUrl(settings.lastUrl);
}

// ---------- 別窓 ----------

/** このレス欄を休ませる（読み上げ・取得・タイマーを止める）。別窓が持ち主になる */
function suspendHere() {
  active = false;
  stopReading(false);
  stopTimer();
  streamControl.suspend();
  applyNow();
}

/** 別窓で開く。メイン画面のレス欄は休み、別窓が見ていたスレの続きを開く */
async function popOut() {
  suspendHere();
  api.close().catch(() => {});
  await save({ popped: true });
  window.electronAPI.resWindow.open().catch((error) => console.error('[ResViewer] 別窓を開けません', error));
}

/** 別窓から本体へ戻す（別窓を閉じると、メイン画面のレス欄が続きを開く） */
function popIn() {
  stopReading(false);
  stopTimer();
  api.close().catch(() => {});
  window.electronAPI.resWindow.close().catch(() => window.close());
}

/** 別窓が閉じたとき（メイン画面で） */
async function resumeHere() {
  try {
    settingsController.replace(await api.getSettings());
  } catch {
    settings = { ...settings, popped: false };
  }
  active = true;
  streamControl.resume();
  apply();
  if (settings.lastUrl) openUrl(settings.lastUrl);
}

start();

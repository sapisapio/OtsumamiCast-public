const { ipcMain, app } = require('electron');
// 設定ファイル（app-settings.json）のフォルダ。exe の横の settings
const settingsDir = () => process.env.OTS_USER_DATA;
const settings = require('../config/app-settings');
const { parseThreadUrl, parseBoardUrl, fetchThreadList } = require('../bbs/thread-reader');
const { parseFastTarget } = require('../bbs/jpnkn-fast');
const { FeedSession } = require('../bbs/feed-session');
const { postNewThread } = require('../bbs/poster');
const { listEngineVoices, synthesize } = require('../tts/engine-client');
const { normalizeStream } = require('../config/stream-settings');
const { monitorState } = require('../server/monitor-state');

const DEFAULTS = {
  hidden: false,
  popped: false,     // レス欄を別窓で開いている
  position: 'top',
  ratio: 0.45,
  collapsed: '',
  autoUpdate: true,
  openLast: true,
  lastUrl: '',
  fastMode: 'fast',
  layout: 'one',
  fields: { number: true, name: false, date: false, time: true, id: false },
  separators: true,
  fontSize: 12,
  // 読み上げ
  audioMode: 'speech',
  voice: '',
  volume: 100,
  rate: 0,
  sound: 'sound1',
  soundVolume: 100,
  autoAdvance: true,
  speakNumber: true,
  maxChars: 100,
  aaLength: 200,
  aaText: 'アスキーアート',
  pronunciations: null,
  ngWords: '',
  // 書き込み（スレ立て）の名前とメール
  postName: '',
  postMail: '',
  // 最後に立てたスレのタイトル（次のスレ立てで「＋1」の下書きに使う）
  postLastTitle: ''
};

const FAST_MODES = ['fast', 'board', 'http'];
const AUDIO_MODES = ['speech', 'sound', 'silent', 'speechSound'];
const SOUNDS = ['sound1', 'sound2', 'sound3'];

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
}

function shortText(value, max, fallback) {
  return typeof value === 'string' && value.length <= max ? value : fallback;
}

/** 保存されたレスビューワ設定を、想定した形と範囲に揃える */
function normalizeSettings(value) {
  const v = value && typeof value === 'object' ? value : {};
  const fields = v.fields && typeof v.fields === 'object' ? v.fields : {};
  const ratio = Number(v.ratio);
  const fontSize = Number(v.fontSize);
  return {
    hidden: v.hidden === true,
    popped: v.popped === true,
    position: v.position === 'bottom' ? 'bottom' : 'top',
    ratio: Number.isFinite(ratio) ? Math.max(0.1, Math.min(0.9, ratio)) : DEFAULTS.ratio,
    collapsed: v.collapsed === 'res' || v.collapsed === 'tabs' ? v.collapsed : '',
    autoUpdate: v.autoUpdate !== false,
    openLast: v.openLast !== false,
    fastMode: FAST_MODES.includes(v.fastMode) ? v.fastMode : DEFAULTS.fastMode,
    lastUrl: typeof v.lastUrl === 'string' && v.lastUrl.length < 2048 ? v.lastUrl : '',
    layout: v.layout === 'two' ? 'two' : 'one',
    fields: Object.fromEntries(Object.keys(DEFAULTS.fields).map((key) =>
      [key, typeof fields[key] === 'boolean' ? fields[key] : DEFAULTS.fields[key]])),
    separators: v.separators !== false,
    fontSize: Number.isFinite(fontSize) ? Math.max(9, Math.min(40, Math.round(fontSize))) : DEFAULTS.fontSize,
    audioMode: AUDIO_MODES.includes(v.audioMode) ? v.audioMode : DEFAULTS.audioMode,
    voice: shortText(v.voice, 200, DEFAULTS.voice),
    volume: clampInt(v.volume, 0, 100, DEFAULTS.volume),
    rate: clampInt(v.rate, -10, 10, DEFAULTS.rate),
    sound: SOUNDS.includes(v.sound) ? v.sound : DEFAULTS.sound,
    soundVolume: clampInt(v.soundVolume, 0, 100, DEFAULTS.soundVolume),
    autoAdvance: v.autoAdvance !== false,
    speakNumber: v.speakNumber !== false,
    maxChars: clampInt(v.maxChars, 10, 1000, DEFAULTS.maxChars),
    aaLength: clampInt(v.aaLength, 20, 5000, DEFAULTS.aaLength),
    aaText: shortText(v.aaText, 100, DEFAULTS.aaText),
    // null は「既定の読み替えを使う」
    pronunciations: shortText(v.pronunciations, 20000, DEFAULTS.pronunciations),
    ngWords: shortText(v.ngWords, 20000, DEFAULTS.ngWords),
    postName: shortText(v.postName, 64, DEFAULTS.postName),
    postMail: shortText(v.postMail, 64, DEFAULTS.postMail),
    postLastTitle: shortText(v.postLastTitle, 100, DEFAULTS.postLastTitle),
    // 配信向けの窓とショートカットキー
    stream: normalizeStream(v.stream)
  };
}

/**
 * レスビューワの IPC を登録する。メインウィンドウからの呼び出しだけを受け付ける
 */
function registerBbsHandlers(isMain, isOwner = isMain, {onReplies=()=>{}} = {}) {
  const recordReplies=(info,responses,reset=false,baseline=false)=>{
    monitorState.setReplies(info,responses,reset);
    onReplies({info,responses,baseline});
  };
  let busy = null;
  let target = null; // 知らせを送る画面
  const session = new FeedSession({
    send: (channel, payload) => {
      if (channel === 'bbs-push') recordReplies(payload.info, payload.responses);
      if (target && !target.isDestroyed()) target.send(channel, payload);
    }
  });

  const guard = (handler) => async (event, ...args) => {
    if (!isMain(event)) throw new Error('許可されていない画面です');
    target = event.sender;
    return handler(...args);
  };

  // 取得が重ならないようにする
  const serialize = (task) => {
    const run = (busy || Promise.resolve()).then(task);
    // 呼び出し元には失敗を返し、順番待ち用の Promise は必ず成功させる。
    const settled = run.then(() => {}, () => {}).then(() => { if (busy === settled) busy = null; });
    busy = settled;
    return run;
  };

  const rememberUrl = (url) => {
    const dir = settingsDir();
    settings.writeSettings(dir, { resViewer: { ...normalizeSettings(settings.readSettings(dir).resViewer), lastUrl: url } });
  };

  ipcMain.handle('bbs-open', guard((url) => serialize(async () => {
    const text = String(url || '').trim();
    const options = normalizeSettings(settings.readSettings(settingsDir()).resViewer);
    const live = options.autoUpdate;
    if (options.fastMode === 'board' && parseFastTarget(text, true)) {
      const result = await session.openBoard(text, { live });
      recordReplies(result.info, result.responses, true, true);
      rememberUrl(result.info.url);
      return result;
    }
    if (parseThreadUrl(text)) {
      const result = await session.openThread(text, { useFast: options.fastMode !== 'http', live });
      recordReplies(result.info, result.responses, true, true);
      rememberUrl(result.info.url);
      return result;
    }
    if (parseBoardUrl(text)) {
      const result = { kind: 'board', ...(await fetchThreadList(text)) };
      monitorState.setReplies(null, [], true);
      return result;
    }
    throw new Error('対応していない URL です。スレッドか板の URL を入れてください');
  })));

  ipcMain.handle('bbs-update', guard(() => serialize(async () => {
    const result = await session.update();
    if (result) recordReplies(result.info, result.responses, result.reset);
    return result;
  })));

  ipcMain.on('bbs-current', (event, value) => {
    if (isOwner(event)) monitorState.setCurrent(value);
  });

  // スレ立て。成功したら板のスレ一覧を取り直し、立てたスレの URL を探して返す
  ipcMain.handle('bbs-post-thread', guard(async (input) => {
    const result = await postNewThread(input);
    if (!result.ok) return result;
    try {
      const list = await fetchThreadList(input.boardUrl);
      const title = String(input.title || '').trim();
      const found = list.threads.find((t) => t.title === title);
      return { ok: true, threadUrl: found?.url || null, threads: list };
    } catch {
      return { ok: true, threadUrl: null };
    }
  }));

  ipcMain.handle('bbs-live', guard((live) => {
    session.setLive(live);
    return session.info;
  }));

  ipcMain.handle('bbs-close', guard(() => serialize(async () => {
    session.close();
    monitorState.setReplies(null, [], true);
  })));

  ipcMain.handle('tts-voices', guard(() => listEngineVoices()));

  ipcMain.handle('tts-synthesize', guard(async (request) => {
    const wav = await synthesize(request);
    return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.length);
  }));

  ipcMain.handle('res-viewer-settings', guard(() =>
    normalizeSettings(settings.readSettings(settingsDir()).resViewer)));

  ipcMain.handle('res-viewer-settings-save', guard((patch) => {
    const dir = settingsDir();
    const current = normalizeSettings(settings.readSettings(dir).resViewer);
    const next = normalizeSettings({ ...current, ...(patch && typeof patch === 'object' ? patch : {}), lastUrl: current.lastUrl });
    settings.scheduleSettings(dir, { resViewer: next }, (error) => {
      console.error('[ResViewer] 設定を保存できませんでした:', error);
      if (target && !target.isDestroyed()) target.send('bbs-settings-error', '設定を保存できませんでした。保存先の状態を確認してください。');
    });
    return next;
  }));
}

module.exports = { registerBbsHandlers, normalizeSettings };

// PCのタブ・別窓、今後のスマホ画面で共用する表示部分。送信や接続方法はここに持たない。
import { StampSelection } from './selection.js';

const node = (tag, className, text) => {
  const result = document.createElement(tag);
  result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
};

export function createStampMonitor(root, { onOpen, onSize, size = 'normal', onTools, onTop, onRegister, alwaysOnTop = false, resolveUrl = (url) => url } = {}) {
  const selection = new StampSelection();
  let shownId = null;
  let media = null;
  root.classList.add('stamp-monitor');
  root.dataset.size = size;
  const head = node('div', 'sm-head');
  const title = node('h2', 'sm-title', '届いたスタンプ');
  const state = node('span', 'sm-state', '受信待ち');
  state.setAttribute('aria-live', 'polite');
  const actions = node('div', 'sm-actions');
  const button = (text, act, fn) => {
    const b = node('button', 'sm-button', text);
    b.type = 'button'; b.dataset.monitorAct = act; b.addEventListener('click', fn); return b;
  };
  const follow = button('最新へ', 'latest', () => { selection.latest(); render(); });
  const pin = button('表示を固定', 'pin', () => { selection.following ? selection.select() : selection.latest(); render(); });
  actions.append(follow, pin);
  if (onSize) {
    const label = node('label', 'sm-size', '大きさ ');
    const select = node('select', 'sm-select');
    select.setAttribute('aria-label', '確認表示の大きさ');
    for (const [value, text] of [['compact', '小さめ'], ['normal', '標準'], ['large', '大きく']]) select.appendChild(new Option(text, value));
    select.value = size;
    select.addEventListener('change', () => { root.dataset.size = select.value; onSize(select.value); });
    label.appendChild(select); actions.appendChild(label);
  }
  if (onOpen) actions.appendChild(button('別窓で確認', 'open', onOpen));
  if (onTop) {
    const top = button('最前面', 'top', async () => {
      try { alwaysOnTop = await onTop(!alwaysOnTop); top.setAttribute('aria-pressed', String(alwaysOnTop)); }
      catch { status.textContent = '最前面の設定を変更できませんでした'; }
    });
    top.setAttribute('aria-pressed', String(alwaysOnTop)); actions.appendChild(top);
  }
  if (onTools) actions.appendChild(button('送信・管理', 'tools', onTools));
  head.append(title, state, actions);
  const stage = node('div', 'sm-stage');
  const controls = node('div', 'sm-controls');
  const time = node('span', 'sm-time');
  const replay = button('もう一度再生', 'replay', () => {
    if (media?.tagName !== 'VIDEO') return;
    media.currentTime = 0;
    media.play().catch(() => { status.textContent = '動画の再生ボタンを押してください'; });
  });
  const soundLabel = node('label', 'sm-sound');
  const sound = document.createElement('input'); sound.type = 'checkbox';
  soundLabel.append(sound, ' 動画の音');
  sound.addEventListener('change', () => { if (media?.tagName === 'VIDEO') media.muted = !sound.checked; });
  // お絵かきスタンプは、PC本体の画面からスタンプ一覧へ登録できる。
  const register = button('スタンプに登録', 'register', async () => {
    const item = selection.selected;
    if (!item?.drawing || !onRegister) return;
    register.disabled = true;
    try { status.textContent = await onRegister(item) ? 'スタンプ一覧に登録しました。' : '登録できませんでした。'; }
    catch { status.textContent = '登録できませんでした。お絵かきの履歴から消えた可能性があります。'; }
    finally { register.disabled = false; }
  });
  controls.append(time, replay, soundLabel, register);
  const historyTitle = node('div', 'sm-history-title', '直近の履歴');
  const history = node('div', 'sm-history');
  history.setAttribute('aria-label', '届いたスタンプの履歴');
  const status = node('p', 'sm-help', '履歴を押すと表示を固定できます。確認してもスタンプは送信されません。');
  root.replaceChildren(head, stage, controls, historyTitle, history, status);

  function renderMedia() {
    const item = selection.selected;
    if (shownId === item?.id && stage.childNodes.length) return;
    shownId = item?.id;
    if (media?.tagName === 'VIDEO') { media.pause(); media.removeAttribute('src'); media.load(); }
    media = null;
    stage.replaceChildren();
    if (!item) { stage.appendChild(node('p', 'sm-empty', 'まだスタンプが届いていません')); return; }
    media = document.createElement(item.video ? 'video' : 'img');
    media.className = 'sm-media';
    if (item.video) {
      media.muted = !sound.checked; media.volume = 0.5; media.playsInline = true;
      media.controls = true; media.autoplay = true; media.loop = false;
    } else { media.alt = '確認中のスタンプ'; }
    media.addEventListener('error', () => { status.textContent = 'ファイルを表示できません。削除された可能性があります。'; });
    media.src = resolveUrl(item.url);
    stage.appendChild(media);
    if (item.drawing) stage.appendChild(node('span', 'sm-drawing-tag', 'お絵かき'));
    if (item.video) media.play().catch(() => {});
  }

  function render() {
    const item = selection.selected;
    state.textContent = !item ? '受信待ち' : selection.following ? '最新を表示中' : '表示固定中';
    state.classList.toggle('sm-pinned', !selection.following);
    pin.disabled = !item;
    pin.textContent = selection.following ? '表示を固定' : '固定を解除';
    pin.setAttribute('aria-pressed', String(!selection.following));
    follow.disabled = !item || selection.following;
    follow.textContent = selection.pending ? `最新へ（新着 ${selection.pending}件）` : '最新へ';
    time.textContent = item ? `${new Date(item.receivedAt).toLocaleTimeString('ja-JP', { hour12: false })} に受信` : '次が届くまで表示を残します';
    replay.hidden = !item?.video; soundLabel.hidden = !item?.video;
    register.hidden = !item?.drawing || !onRegister;
    renderMedia();
    const fragment = document.createDocumentFragment();
    for (const entry of selection.entries) {
      const thumb = button('', 'history', () => { selection.select(entry); render(); });
      thumb.classList.add('sm-thumb');
      thumb.dataset.entryId = String(entry.id);
      thumb.title = `${new Date(entry.receivedAt).toLocaleTimeString('ja-JP', { hour12: false })} の${entry.drawing ? 'お絵かき' : ''}スタンプを確認`;
      thumb.setAttribute('aria-label', thumb.title);
      thumb.setAttribute('aria-pressed', String(entry.id === item?.id));
      const image = document.createElement('img'); image.alt = ''; image.loading = 'lazy'; image.src = resolveUrl(entry.thumbnail);
      image.addEventListener('error', () => {
        image.remove();
        if (!entry.video && !/\.gif$/i.test(entry.name)) {
          const fallback = document.createElement('img'); fallback.alt = ''; fallback.src = resolveUrl(entry.url); thumb.prepend(fallback);
        }
      }, { once: true });
      thumb.append(image, entry.drawing ? node('span', 'sm-drawing-tag', 'お絵かき') : node('span', 'sm-thumb-kind', entry.video ? '動画' : '画像'));
      fragment.appendChild(thumb);
    }
    const scroll = selection.following ? 0 : history.scrollLeft;
    history.replaceChildren(fragment);
    history.scrollLeft = scroll;
    historyTitle.textContent = selection.entries.length ? `直近の履歴 ${selection.entries.length}件` : '直近の履歴';
  }

  render();
  return {
    update(snapshot) { selection.update(snapshot.entries || []); render(); },
    report(message) { status.textContent = message; }
  };
}

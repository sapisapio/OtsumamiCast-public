// リスナー用の参加画面（listener.html）の動き。CSP で埋め込みスクリプトを禁じているので、ここに置く
// リスナー専用の画面なので、配信者の機能は出さない
window.otsumamiRole = 'viewer';
window.OTSUNAMI_FORCE_VIEWER = true;
document.getElementById('themeToggle').addEventListener('click', () => window.nextTheme && window.nextTheme());

// 開いたらすぐ繋ぎ、切れたら数秒おきに繋ぎ直す（配信者がホストを始めれば、そのまま繋がる）。
// 動画の音は、ブラウザの決まりで画面を一度押すまで出ないが、動画は「おつまみ」タブを押さないと
// 見えないので、そのときに音も出せるようになる
const RETRY_MS = 5000;
const joinBtn = document.getElementById('connectBtn'); // 繋ぐ処理（viewer-controls.js）の呼び出し口
const joinState = document.getElementById('joinState');
let joined = false;
let banned = false;

// 誰のおつまみに繋いでいるか。タブを何枚も開いても見分けられるよう、画面の上とタブ名に出す。
// 配信者がプロフの「名前」を入れている時だけ。無ければ何も出さない
const DEFAULT_TITLE = document.title;
const hostName = document.getElementById('listenerHostName');
const showHostName = (profile) => {
  const name = typeof profile?.name === 'string' ? [...profile.name.replace(/\s+/g, ' ').trim()].slice(0, 40).join('') : '';
  hostName.textContent = name ? `${name}のおつまみ` : '';
  hostName.title = hostName.textContent;
  hostName.hidden = !name;
  document.title = name ? `${name}のおつまみ｜おつまみキャスト` : DEFAULT_TITLE;
};

const isOpen = () => {
  const ws = window.state?.ws;
  return ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
};

const connect = () => {
  if (banned || isOpen()) return;
  joinState.textContent = joined ? '切れました。つなぎ直しています…' : '接続中…';
  joinBtn.click();
};

window.addEventListener('websocket-message', (event) => {
  const type = event.detail?.type;
  if (type === 'profile-config-sync' || type === 'profile-config-updated') showHostName(event.detail.config?.profile);
  if (type === 'joined' || type === 'hostStarted') {
    joined = true;
    joinState.textContent = '参加中';
  } else if (type === 'roomClosed') {
    joinState.textContent = '配信者が受け付けを止めました（再開すると自動でつながります）';
  } else if (type === 'error' && event.detail?.code === 'no-host') {
    joined = false;
    joinState.textContent = '配信者が受け付けを始めると、自動でつながります';
  } else if (type === 'banned') {
    banned = true;
    joinState.textContent = 'この配信には参加できません';
  }
});

// 画面の部品（モジュール）がそろってから繋ぎ始める
window.addEventListener('load', () => {
  // 最初に開くのは案内だが、配信者の設定（使える機能・名前）はプロフの部品が受け取ってタブに反映する。
  // 見えないところで先に読み込んでおく
  window.tabManager?.loadTab('profile');
  connect();
  setInterval(() => {
    if (banned || isOpen()) return;
    connect();
    if (!joined) joinState.textContent = '配信者が受け付けを始めると、自動でつながります';
  }, RETRY_MS);
});

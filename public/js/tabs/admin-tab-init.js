// 接続管理タブの参加URLと接続BAN。
let cachedInviteLink = '';
let cachedBanList = [];

function isHost() {
  return (window.state?.role || window.otsumamiRole || 'viewer') === 'host';
}

export async function initAdminTab() {
  setupEventListeners();
  await Promise.all([updateInviteLink(), loadBanList()]);

  window.addEventListener('otsumamiRoleChanged', () => {
    updateInviteLink();
    loadBanList();
  });
}

async function updateInviteLink() {
  const input = document.getElementById('inviteLinkInput');
  if (!input) return;

  const role = window.state?.role || window.otsumamiRole || 'viewer';
  if (role !== 'host') return;

  // 画面は自分用の入口で開いているので、画面のポートを招待先に使わない。
  // 保存済みの次回ポートではなく、今リスナーを受け付けている番号を使う。
  let port;
  try {
    port = (await window.electronAPI.getServerPort()).current;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('リスナー用のポートが不明です');
  } catch (error) {
    cachedInviteLink = '';
    input.value = '';
    input.placeholder = '参加URLを取得できませんでした';
    console.error('[AdminTab] リスナー用のポートを取得できません:', error);
    return;
  }
  let host;
  try {
    const response = await fetch('https://api.ipify.org?format=json', { cache: 'no-store' });
    if (!response.ok) throw new Error('外部IPの取得に失敗しました');
    const data = await response.json();
    host = typeof data?.ip === 'string' ? data.ip.trim() : '';
    // この取得先はIPv4用。取得失敗や不正な応答をPC自身の住所で代用しない。
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.split('.').some((part) => Number(part) > 255)
      || /^(?:0|127)\./.test(host)) throw new Error('有効な外部IPを取得できませんでした');
  } catch (error) {
    cachedInviteLink = '';
    input.value = '';
    input.placeholder = '外部IPを取得できません。コピーで再試行';
    console.warn('[AdminTab] グローバルIP取得に失敗:', error);
    return;
  }
  input.placeholder = '';

  cachedInviteLink = `http://${host}:${port}`;
  input.value = cachedInviteLink;
}

async function loadBanList() {
  if (!isHost()) return;

  try {
    const response = await fetch('/api/profile-config/ban-list');
    const data = await response.json();
    if (data.success && Array.isArray(data.bannedIps)) {
      cachedBanList = data.bannedIps;
      renderBanList();
    }
  } catch (error) {
    console.error('[AdminTab] BANリスト取得失敗:', error);
  }
}

function renderBanList() {
  const list = document.getElementById('banList');
  if (!list) return;

  list.replaceChildren();

  if (!cachedBanList.length) {
    const empty = document.createElement('div');
    empty.className = 'small-text';
    empty.textContent = 'BAN対象はありません';
    list.appendChild(empty);
    return;
  }

  cachedBanList.forEach((ip) => {
    const item = document.createElement('div');
    item.className = 'admin-ban-item';

    const label = document.createElement('span');
    label.textContent = ip;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn btn-small';
    removeBtn.type = 'button';
    removeBtn.textContent = '解除';
    removeBtn.addEventListener('click', () => removeBanIp(ip));

    item.append(label, removeBtn);
    list.appendChild(item);
  });
}

async function addBanIp() {
  if (!isHost()) return;

  const input = document.getElementById('banIpInput');
  if (!input) return;

  const ip = input.value.trim();
  if (!ip) return;

  try {
    const response = await fetch('/api/profile-config/ban-list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip })
    });
    const data = await response.json();
    if (data.success && Array.isArray(data.bannedIps)) {
      cachedBanList = data.bannedIps;
      renderBanList();
      input.value = '';
      window.showToast?.('BANリストに追加しました', 'success');
    } else {
      window.showToast?.(data.message || 'BANリストの更新に失敗しました', 'error');
    }
  } catch (error) {
    console.error('[AdminTab] BAN追加失敗:', error);
    window.showToast?.('BANリストの更新に失敗しました', 'error');
  }
}

async function removeBanIp(ip) {
  if (!isHost()) return;

  try {
    const response = await fetch(`/api/profile-config/ban-list/${encodeURIComponent(ip)}`, {
      method: 'DELETE'
    });
    const data = await response.json();
    if (data.success && Array.isArray(data.bannedIps)) {
      cachedBanList = data.bannedIps;
      renderBanList();
      window.showToast?.('BANを解除しました', 'success');
    } else {
      window.showToast?.(data.message || 'BAN解除に失敗しました', 'error');
    }
  } catch (error) {
    console.error('[AdminTab] BAN解除失敗:', error);
    window.showToast?.('BAN解除に失敗しました', 'error');
  }
}

function setupEventListeners() {
  document.getElementById('inviteLinkCopyBtn')?.addEventListener('click', async () => {
    await updateInviteLink();
    if (!cachedInviteLink) {
      window.showToast?.('参加URLを取得できません。接続を確認して再試行してください', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(cachedInviteLink);
      window.showToast?.('招待リンクをコピーしました', 'success');
    } catch (error) {
      window.showToast?.('コピーに失敗しました', 'error');
    }
  });

  document.getElementById('banIpAddBtn')?.addEventListener('click', addBanIp);
  document.getElementById('banIpInput')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addBanIp();
    }
  });
}

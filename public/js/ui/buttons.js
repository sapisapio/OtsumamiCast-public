import { connectionUrl } from '../connection-target.js';
import { initLanMonitorButton } from '../lan-monitor/host.js';
// ===== その他ボタン機能 =====

import { state, logStatus } from '../main.js';
import { openInBrowser, showMessage } from '../utils.js';
import { URLS, MESSAGES } from '../constants.js';

/**
 * その他ボタン機能を初期化
 */
export function initButtons() {
  initOpenBrowserButtons();
  initLanMonitorButton();
  initUpnpButton();
  initUpnpAutoOpen();
  initPortCheckButton();
  initServerPortSettings();
  
  console.log('[Buttons] Initialized');
}

/**
 * ブラウザで開くボタン（ホスト/リスナー両対応）
 */
function initOpenBrowserButtons() {
  const openBrowserBtnHost = document.getElementById('openBrowserBtnHost');
  const openBrowserBtnViewer = document.getElementById('openBrowserBtnViewer');

  const toHttpFromWs = (wsAddress) => {
    if (!wsAddress || typeof wsAddress !== 'string') return null;
    try {
      const wsUrl = new URL(wsAddress);
      const protocol = wsUrl.protocol === 'wss:' ? 'https:' : 'http:';
      return `${protocol}//${wsUrl.host}`;
    } catch (error) {
      return null;
    }
  };

  const normalizeViewerTarget = (rawTarget) => {
    if (!rawTarget || typeof rawTarget !== 'string') return null;
    const input = rawTarget.trim();
    if (!input) return null;
    try {
      return toHttpFromWs(connectionUrl(input));
    } catch (error) {
      return null;
    }
  };

  const resolveViewerOpenUrl = () => {
    const connectedUrl = toHttpFromWs(state.ws?.url);
    if (connectedUrl) return connectedUrl;

    const customIpInput = document.getElementById('customIp');
    const customValue = normalizeViewerTarget(customIpInput?.value || '');
    if (customValue) return customValue;

    const hostSelect = document.getElementById('hostSelect');
    const selectedValue = normalizeViewerTarget(hostSelect?.value || '');
    if (selectedValue) return selectedValue;

    return URLS.LOCAL_SERVER;
  };
  
  if (openBrowserBtnHost) {
    openBrowserBtnHost.addEventListener('click', async () => {
      let port = location.port;
      try { port = String((await window.electronAPI?.getServerPort?.())?.current || port); } catch { /* そのまま */ }
      await openInBrowser(`http://localhost:${port}/`);
    });
  }
  
  if (openBrowserBtnViewer) {
    openBrowserBtnViewer.addEventListener('click', async () => {
      await openInBrowser(resolveViewerOpenUrl());
    });
  }
}

/**
 * ポート自動解放ボタン
 */
function initUpnpButton() {
  const autoOpenPortBtn = document.getElementById('autoOpenPortBtn');
  
  if (!autoOpenPortBtn) return;
  
  autoOpenPortBtn.addEventListener('click', async () => {
    const originalText = autoOpenPortBtn.textContent;
    
    autoOpenPortBtn.textContent = '開放中...';
    autoOpenPortBtn.disabled = true;
    
    try {
      const response = await fetch(URLS.UPNP_OPEN, {
        method: 'POST'
      });
      
      const data = await response.json();
      
      if (data.success) {
        showMessage('? ' + data.message, 'success');
        logStatus('UPnP: ポート開放成功');
      } else {
        const reason = data.message || data.error || 'ポート自動開放に失敗しました';
        showMessage('?? ' + reason + '\n\n手動でルーターの設定を行ってください。', 'warning');
        logStatus('UPnP: ポート開放失敗');
      }
    } catch (e) {
      console.error('UPnPエラー:', e);
      showMessage('?? ポート自動開放に失敗しました。\n\nルーターがUPnPに対応していないか、無効になっている可能性があります。\n手動でルーターの設定を行ってください。', 'error');
      logStatus('UPnP: エラー');
    } finally {
      autoOpenPortBtn.textContent = originalText;
      autoOpenPortBtn.disabled = false;
    }
  });
}

/**
 * ポート開放確認ボタン
 */
function initPortCheckButton() {
  const checkPortBtn = document.getElementById('checkPortBtn');
  if (!checkPortBtn) return;

  checkPortBtn.addEventListener('click', async () => {
    await openInBrowser(URLS.PORT_CHECK);
  });
}

/**
 * 「ホスト開始時に自動で開放」のチェック（アプリだけ）。
 * 入っていればホスト開始でポートを開け、ホスト解除で閉じる（配信していない間は閉じておく）。
 * ホスト解除で閉じるのは、ボタンで開けた分も同じ（自動で開けたポートはホスト中だけ開いている）
 */
async function initUpnpAutoOpen() {
  const label = document.getElementById('upnpAutoOpenLabel');
  const box = document.getElementById('upnpAutoOpen');
  if (!label || !box || !window.electronAPI?.getUpnpAutoOpen) return;
  label.style.display = 'inline-flex';
  try {
    box.checked = await window.electronAPI.getUpnpAutoOpen();
  } catch (error) {
    console.error('自動開放の設定を読めません:', error);
  }
  box.addEventListener('change', async () => {
    try {
      await window.electronAPI.saveUpnpAutoOpen(box.checked);
    } catch (error) {
      console.error('自動開放の設定を保存できません:', error);
      return;
    }
    // ホスト中に入れたときは、その場でも開放する（結果はいつものメッセージで知らせる）
    if (box.checked && state.hosting) document.getElementById('autoOpenPortBtn')?.click();
  });

  // ホスト開始・解除に合わせて開け閉めする。ルーターに手動で開放設定をしている場合などは
  // 失敗するが、そのたびに知らせるとうるさいので、状態の欄に書くだけにする
  window.addEventListener('hostingStateChanged', async (event) => {
    const hosting = event.detail?.hosting === true;
    if (hosting && !box.checked) return;
    try {
      const response = await fetch(hosting ? URLS.UPNP_OPEN : URLS.UPNP_CLOSE, { method: 'POST' });
      const data = await response.json();
      logStatus(`UPnP: ${hosting ? '自動開放' : '閉鎖'}${data.success ? '' : 'できませんでした'}${data.message ? `（${data.message}）` : ''}`);
    } catch (error) {
      console.warn('UPnP の自動開け閉めに失敗:', error);
    }
  });
}

async function initServerPortSettings() {
  if (!window.electronAPI?.getServerPort) return;
  const section = document.getElementById('serverPortSettings');
  const input = document.getElementById('serverPort');
  const status = document.getElementById('serverPortStatus');
  const summary = document.getElementById('serverPortSummary');
  try {
    const { current, saved } = await window.electronAPI.getServerPort();
    section.hidden = false;
    input.value = saved;
    status.textContent = '使用中: ' + current;
    summary.textContent = `${current} 番で使用中` + (Number(saved) !== Number(current) ? `（次回 ${saved} 番）` : '');
    document.getElementById('saveServerPort').addEventListener('click', async () => {
      if (!input.reportValidity() || !input.value) return;
      try {
        await window.electronAPI.saveServerPort(input.value);
        status.textContent = '保存しました。アプリを再起動すると ' + input.value + ' 番で起動します。';
        summary.textContent = `${current} 番で使用中` + (Number(input.value) !== Number(current) ? `（次回 ${input.value} 番）` : '');
      } catch (error) { status.textContent = error.message; }
    });
  } catch (error) { console.error(error); }
}

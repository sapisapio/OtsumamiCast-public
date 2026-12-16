// ===== リスナー用UI制御 =====

import { state } from '../main.js';
import { connectWs, loadYP } from '../websocket.js';
import { showMessage } from '../utils.js';
import { MESSAGES } from '../constants.js';

/**
 * リスナー用UI機能を初期化
 */
export function initViewerControls() {
  initYpButtons();
  initCustomIpButton();
  
  console.log('[ViewerControls] Initialized');
}

/**
 * YP関連ボタン
 */
function initYpButtons() {
  const reloadYpBtn = document.getElementById('reloadYpBtn');
  const connectBtn = document.getElementById('connectBtn');
  
  if (reloadYpBtn) {
    reloadYpBtn.addEventListener('click', loadYP);
  }
  
  if (connectBtn) {
    connectBtn.addEventListener('click', () => connectWs());
  }
}

/**
 * カスタムIP接続ボタン
 */
function initCustomIpButton() {
  const customConnectBtn = document.getElementById('customConnectBtn');
  
  if (!customConnectBtn) return;
  
  customConnectBtn.addEventListener('click', () => {
    const customIpInput = document.getElementById('customIp');
    if (!customIpInput) return;
    
    const customIp = customIpInput.value.trim();
    if (!customIp) {
      showMessage(MESSAGES.IP_REQUIRED, 'warning');
      return;
    }
    connectWs(customIp);
  });
}

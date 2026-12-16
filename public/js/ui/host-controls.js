// ===== ホスト用UI制御 =====

import { state, logStatus } from '../main.js';
import { connectWs } from '../websocket.js';

/**
 * ホスト用UI機能を初期化
 */
export function initHostControls() {
  initHostStartButton();
  
  console.log('[HostControls] Initialized');
}

/**
 * ホスト開始/解除ボタン
 */
function initHostStartButton() {
  const startHostBtn = document.getElementById('startHostBtn');
  
  if (!startHostBtn) return;
  
  startHostBtn.addEventListener('click', () => {
  state.hosting = !state.hosting;
  
  if (state.hosting) {
    // ホスト開始
    startHostBtn.textContent = 'ホスト解除';
    startHostBtn.classList.remove('btn-primary');
    startHostBtn.classList.add('btn-danger');
    
    // ★ ホスト状態変更イベントを発火
    window.dispatchEvent(new CustomEvent('hostingStateChanged', { 
      detail: { hosting: true } 
    }));
    
    // WebSocket接続
    setTimeout(() => {
      connectWs();
    }, 200);
    
    // オーバーレイを自動で開く
    if (window.electronAPI?.openOverlay) {
      window.electronAPI.openOverlay();
    }
     } else {
    // ホスト解除
    startHostBtn.textContent = 'ホスト開始';
    startHostBtn.classList.add('btn-primary');
    startHostBtn.classList.remove('btn-danger');
    
    // ★ ホスト状態変更イベントを発火
    window.dispatchEvent(new CustomEvent('hostingStateChanged', { 
      detail: { hosting: false } 
    }));
      
      // WebSocket切断
      if (state.ws) {
        state.ws.close();
        state.ws = null;
      }
      logStatus('ホスト解除');
    }
  });
}

// ===== グローバル状態管理（リファクタリング版） =====

import { CONFIG } from './constants.js';
import { parseVideoId, logStatus } from './utils.js';

// ===== 状態管理 =====
export const state = {
  ws: null,
  // アプリ（配信者専用）は最初から配信者。ブラウザで開いた参加画面はリスナー
  role: window.electronAPI ? "host" : "viewer",
  FIXED_ROOM_ID: CONFIG.FIXED_ROOM_ID,
  hosting: false
};

// ===== エクスポート（後方互換性のため） =====
export { parseVideoId, logStatus };

// ===== グローバルアクセス用 =====
window.state = state;
window.parseVideoId = parseVideoId;
window.logStatus = logStatus;

console.log('[Main] State manager initialized');

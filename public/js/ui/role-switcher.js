// ===== 配信者・リスナーの表示の初期化 =====
// 配信者のアプリ（index.html）は配信者、リスナー画面（listener.html）はリスナーで固定。
// 途中で切り替える仕組みはない。アプリで一度だけ「配信者」と決め、知らせを出す（タイトルバーなどが読む）

import { state } from '../main.js';

export function initRoleSwitcher() {
  if (window.electronAPI) applyRole('host');
}

function applyRole(newRole) {
  state.role = newRole;
  window.otsumamiRole = newRole;
  appPrefs.setItem('otsumami-role', newRole);
  window.dispatchEvent(new CustomEvent('otsumamiRoleChanged', { detail: { role: newRole } }));
}

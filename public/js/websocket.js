import { stampViewConfig } from './stamp-view-preferences.js';
import { addAppStamp } from './stamps-app.js';
import { connectionUrl, resolveAsset } from './connection-target.js';
import { canUseStampListNotice, onStampListChanged, resetStampListVersion } from './stamp-list-sync.js';
import { state, logStatus } from './main.js';

// ===== YP関連 =====
export async function loadYP() {
  const select = document.getElementById('hostSelect');
  const status = document.getElementById('ypStatus');
  
  status.textContent = '読み込み中...';
  select.innerHTML = '<option value="">読み込み中...</option>';
  
  try {
    const res = await fetch('/api/yp');
    const text = await res.text();
    
    const lines = text.trim().split('\n');
    const hosts = [];
    
    for (const line of lines) {
      const parts = line.split('<>');
      if (parts.length < 3) continue;
      
      const name = parts[0].trim();
      const ipPort = parts[2].trim();
      
      if (!name || !ipPort) continue;
      
      const ip = ipPort.split(':')[0];
      
      hosts.push({ name, ip });
    }
    
    select.innerHTML = '<option value="">-- 配信者を選択 --</option>';
    hosts.forEach(host => {
      const option = document.createElement('option');
      option.value = host.ip;
      option.textContent = host.name;
      select.appendChild(option);
    });
    
    status.textContent = `${hosts.length}件の配信者`;
    
  } catch (err) {
    console.error(err);
    select.innerHTML = '<option value="">読み込み失敗</option>';
    status.textContent = 'エラー: ' + err.message;
  }
}

// ===== WebSocket関連 =====
export function connectWs(customIp = null) {
  // 既存の接続があれば切断
  if (state.ws && state.ws.readyState !== WebSocket.CLOSED) {
    console.log('前の接続を切断します...');
    state.ws.close();
    state.ws = null;
    logStatus('前の接続を切断しました');
    
    setTimeout(() => connectWs(customIp), 300);
    return;
  }
  // ★ 追加：グローバルにロールを公開
  window.otsumamiRole = state.role;
  window.isHost = (state.role === 'host');
  
  let wsUrl;
  try {
    if (state.role === 'host') {
      if (!state.hosting) return;
      wsUrl = connectionUrl(window.location.origin);
    } else {
      const params = new URLSearchParams(window.location.search);
      const target = customIp || params.get('host') || params.get('ip') || params.get('target') ||
        document.getElementById('hostSelect')?.value ||
        (!window.electronAPI ? window.location.origin : '');
      if (!target) { alert('配信者のURLまたはIP:ポートを入力してください'); return; }
      wsUrl = connectionUrl(target);
    }
  } catch (error) { alert(error.message); return; }

  console.log('接続先:', wsUrl);

  const socket = new WebSocket(wsUrl);
  state.ws = socket;
  window.otsumamiRemoteProfile = null;
  window.otsumamiRemoteStampConfig = null;
  resetStampListVersion();
 // ★ 追加：スタンプ用に ws をグローバルへ
  window.otsumamiWs = state.ws;

  socket.onopen = () => {
    if (state.ws !== socket) return;
    state.ws.send(JSON.stringify({
      type: 'join',
      roomId: state.FIXED_ROOM_ID,
      role: state.role,
      // 一覧の変化を小さな知らせで受け取り、一覧は圧縮して取りに行く（できるときだけ）
      ...(canUseStampListNotice(socket) ? { stampListMode: 'notice' } : {})
    }));
    logStatus(`接続完了: ${state.role}`);
  };

  socket.onmessage = (event) => {
    if (state.ws !== socket) return;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === 'profile-config-sync' || data.type === 'profile-config-updated') {
      window.otsumamiRemoteProfile = data.config;
    }
    if (data.type === 'stamp-config') window.otsumamiRemoteStampConfig = data.config;
    window.dispatchEvent(new CustomEvent('websocket-message', { detail: data }));

    if (data.type === 'joined') {
      logStatus(`部屋 ${data.roomId} に ${data.role} として参加`);
    }

    if (data.type === 'banned') {
      if (window.showToast) {
        window.showToast('この配信には参加できません', 'error');
      } else {
        alert('この配信には参加できません');
      }
      logStatus('BAN: 接続拒否');
      if (state.ws) {
        state.ws.close();
      }
      return;
    }

    if (data.type === 'error') {
      // ★ 重複追加の通知はエラー扱いにしない（サーバーは互換性のため
      // type:'error' + code:'stamp-duplicate' で送る）。トーストで案内する。
      // 配信者がまだホストを始めていない：参加画面が自動で繋ぎ直すので、知らせの窓は出さない
      if (data.code === 'no-host') {
        logStatus('配信者がホストを開始するのを待っています');
        return;
      }
      if (data.code === 'stamp-duplicate') {
        if (window.showToast) {
          window.showToast(data.message || 'このスタンプは既に追加済みです', 'success');
        }
        return;
      }
      // ★ alertWithFocus を使用
      if (window.alertWithFocus) {
        window.alertWithFocus(data.message || 'エラーが発生しました');
      } else {
        alert(data.message || 'エラーが発生しました');
      }
      logStatus('エラー: ' + (data.message || '不明'));
      return;
    }

    if (data.type === 'roomClosed') {
      logStatus(`部屋クローズ(ホスト終了)`);
      return;
    }
// ★ スタンプリスト更新（ホスト・リスナー共通）
    if (data.type === 'stamp-list-changed') {
      onStampListChanged(data.version, socket, (list) => {
        if (state.ws === socket) applyStampList(list, socket);
      });
      return;
    }
    if (data.type === 'stamp-list') {
      applyStampList(data, socket);
      return;
    }
    function applyStampList(data, socket) {
      if (data.categories && window.otsumamiStamp) {
        window.otsumamiStamp.updateCategories(data.categories);

      }
      if (
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.updateStampListFromServer === 'function'
      ) {
        const stamps = Array.isArray(data.stamps) ? data.stamps : [];
        window.otsumamiStamp.updateStampListFromServer(stamps, socket);
      }

      // ラウドネスマップをオーバーレイへ転送（音量均一化 ffmpeg計測用）
      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        const loudness = {};
        (Array.isArray(data.stamps) ? data.stamps : []).forEach((stamp) => {
          if (stamp && typeof stamp.loudnessLufs === 'number' && typeof stamp.url === 'string') {
            loudness[stamp.url.replace(/^\//, '')] = stamp.loudnessLufs;
          }
        });
        window.electronAPI.sendToOverlay('send-stamp-loudness', { loudness });
      }
    }

    // 全スタンプリストを取り直さず、最近使った欄だけ同期する。
    if (data.type === 'stamp-used') {
      if (
        data.url &&
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.applyStampUsage === 'function'
      ) {
        window.otsumamiStamp.applyStampUsage(
          resolveAsset(data.url, socket),
          data.lastUsedAt
        );
      }
      return;
    }

    // ★ P2: 重複追加がサーバーで検出された場合の通知（追加はスキップ済み）
    // （旧形式 type:'stamp-add-duplicate' と新形式 type:'error'+code の両対応）
    if (data.type === 'stamp-add-duplicate') {
      if (window.showToast) {
        window.showToast('このスタンプは既に追加済みです', 'success');
      }
      return;
    }

    if (data.type === 'stamp-thumb-regenerate-result') {
      const total = Number(data.total || 0);
      const successCount = Number(data.successCount || 0);
      const failCount = Number(data.failCount || 0);
      const scope = data.scope === 'selected' ? '選択スタンプ' : '全スタンプ';
      const message = `${scope}のサムネイル再生成完了: ${successCount}/${total}件成功` +
        (failCount > 0 ? `（失敗 ${failCount}件）` : '');

      if (window.showToast) {
        window.showToast(message, failCount > 0 ? 'error' : 'success');
      } else {
        alert(message);
      }
      return;
    }

    if (data.type === 'stamp-thumb-regenerate-progress') {
      if (
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.updateThumbRegenerateProgress === 'function'
      ) {
        window.otsumamiStamp.updateThumbRegenerateProgress(data);
      }
      return;
    }

    if (data.type === 'stamp-loudness-progress') {
      if (
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.updateLoudnessProgress === 'function'
      ) {
        window.otsumamiStamp.updateLoudnessProgress(data);
      }
      return;
    }

    // ★ 設定受信（接続時）
    if (data.type === 'stamp-config') {
      const config = stampViewConfig(data.config || {});

      if (
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.applyStaticThumbnailPreviewSetting === 'function'
      ) {
        window.otsumamiStamp.applyStaticThumbnailPreviewSetting(!!config.staticThumbnailPreview);
        if (typeof window.otsumamiStamp.applyThumbnailHoverZoomSetting === 'function') {
          window.otsumamiStamp.applyThumbnailHoverZoomSetting(!!config.thumbnailHoverZoom);
        }
        window.otsumamiStamp.renderRecentStamps();
        window.otsumamiStamp.renderStampList();
      }

      if (
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        // 音量設定をオーバーレイに送信
        window.electronAPI.sendToOverlay('send-video-volume', {
          volume: config.videoVolume ?? 50,
          muted: config.muteVideo || false
        });

        // 音量均一化設定をオーバーレイに送信
        window.electronAPI.sendToOverlay('send-video-normalize', {
          enabled: !!config.videoStampNormalize,
          mode: config.videoStampNormalizeMode === 'ffmpeg' ? 'ffmpeg' : 'realtime'
        });
        
        // 表示時間をオーバーレイに送信
        window.electronAPI.sendToOverlay('send-stamp-duration', {
          duration: config.stampDuration || 3,
          baseSize: config.stampBaseSize || 220,
          playToEnd: !!config.stampVideoPlayToEnd
        });
        
        // 動画スタンプ連打防止設定をオーバーレイに送信
        window.electronAPI.sendToOverlay('send-video-anti-spam', {
          enabled: !!config.videoStampAntiSpam,
          mode: config.videoStampAntiSpamMode === 'replace' ? 'replace' : 'ignore'
        });
        
        console.log('?? 設定を受信してオーバーレイに転送:', config);
      }
      return;
    }

    // ★ ホストが stamp を受け取ったとき、オーバーレイへ送る
    if (data.type === 'stamp') {
      // ホストクライアントだけ処理する
      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendStamp === 'function'
      ) {
        const payload = data.payload || {};
        if (payload.filename) {
          window.electronAPI.sendStamp({
            filename: payload.filename
          });
        }
      }
      return;
    }

    if (data.type === 'vcast-config') {
      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        window.electronAPI.sendToOverlay('vcast-config', data.config);
      }
      return;
    }

    if (data.type === 'vcast-state') {
      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        window.electronAPI.sendToOverlay('vcast-state', data.state);
      }
      window.dispatchEvent(new CustomEvent('vcastStateUpdated', { detail: data.state }));
      return;
    }

    if (data.type === 'ohinerimaki-bell') {
      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        window.electronAPI.sendToOverlay('ohinerimaki-bell', data);
      }

      if (window.otsumamiOhinerimaki && typeof window.otsumamiOhinerimaki.handleBell === 'function') {
        window.otsumamiOhinerimaki.handleBell(data);
      }
      return;
    }

    if (data.type === 'ohinerimaki-deleted') {
      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        window.electronAPI.sendToOverlay('ohinerimaki-deleted', data);
      }

      if (window.otsumamiOhinerimaki && typeof window.otsumamiOhinerimaki.handleDeleted === 'function') {
        window.otsumamiOhinerimaki.handleDeleted(data);
      }
      return;
    }

    if (data.type === 'vcast-reaction') {
      const detail = {
        action: data.action,
        points: data.points,
        mood: data.mood,
        personality: data.personality,
        totalPoints: data.totalPoints
      };
      window.dispatchEvent(new CustomEvent('vcastStateUpdated', { detail }));

      if (
        state.role === 'host' &&
        window.electronAPI &&
        typeof window.electronAPI.sendToOverlay === 'function'
      ) {
        window.electronAPI.sendToOverlay('vcast-reaction', detail);
      }

      if (window.showToast) {
        window.showToast(`? リアクション +${data.points}`, 'success');
      }
      return;
    }
  };

  socket.onclose = () => {
    if (state.ws !== socket) return;
    logStatus('接続切断');
  };

  socket.onerror = (err) => {
    if (state.ws !== socket) return;
    console.error(err);
    logStatus('接続エラー');
  };
}


// ===== スタンプ管理メッセージ送信 =====
window.otsumamiWS = window.otsumamiWS || {};

window.otsumamiWS.sendStampAddRequest = function (url, options = {}) {
  if (window.electronAPI?.stampAdmin) return addAppStamp('discord', { url });
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  const { password = null, serverId = null } = options || {};

  state.ws.send(
    JSON.stringify({
      type: 'stamp-add',
      url,
      password,
      serverId
    })
  );
};
// ★ 追加：スタンプ並び替え
window.otsumamiWS.sendStampReorderRequest = function (urls) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-reorder',
      urls
    })
  );
};
window.otsumamiWS.sendStampCategoryAddToStamps = function (urls, categoryId) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-category-add',
      urls,
      category: categoryId
    })
  );
};

window.otsumamiWS.sendStampCategoryRemoveFromStamps = function (urls, categoryId) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-category-remove',
      urls,
      category: categoryId
    })
  );
};

// ★ P2-G: 複数カテゴリの一括操作を1メッセージで送る（サーバーは categories 配列を
// 受領し、ブロードキャスト1回で済む。旧サーバーには届かないため、呼び出し側では
// 関数が無い場合の従来動作（カテゴリ数만큼単発送信）へフォールバックする）
window.otsumamiWS.sendStampCategoriesBatch = function (urls, categoryIds, mode) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: mode === 'remove' ? 'stamp-category-remove' : 'stamp-category-add',
      urls,
      categories: categoryIds
    })
  );
};

window.otsumamiWS.sendStampCategoryAddRequest = function (id, label) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-category-def-add',
      id,
      label
    })
  );
};

// 名前だけで作る（IDはサーバーが付ける）。urls を付けると、作ってすぐそのスタンプを入れる
window.otsumamiWS.sendStampCategoryCreate = function (label, urls = []) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify({ type: 'stamp-category-def-add', label, urls }));
  return true;
};

// from から外して to に入れる（履歴では1つの操作）
window.otsumamiWS.sendStampCategoryMove = function (urls, from, to) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify({ type: 'stamp-category-move', urls, from, to }));
  return true;
};

window.otsumamiWS.sendStampCategoryRename = function (id, label) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify({ type: 'stamp-category-rename', id, label }));
  return true;
};

window.otsumamiWS.sendStampCategoryHistoryRequest = function () {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify({ type: 'stamp-category-history' }));
  return true;
};

// until：その操作より後のものもまとめて戻す（配信者だけ）
window.otsumamiWS.sendStampCategoryUndo = function (id, until = false) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify({ type: 'stamp-category-undo', id, until: !!until }));
  return true;
};

window.otsumamiWS.sendStampCategoryDeleteRequest = function (id) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-category-delete',
      id
    })
  );
};

window.otsumamiWS.sendStampDeleteRequest = function (urls) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-delete',
      urls
    })
  );
};

window.otsumamiWS.sendStampThumbRebuildAllRequest = function () {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-thumb-regenerate-all'
    })
  );
};

window.otsumamiWS.sendStampThumbRebuildSelectedRequest = function (urls) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-thumb-regenerate-selected',
      urls
    })
  );
};

window.otsumamiWS.sendStampLoudnessMeasureAllRequest = function () {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  state.ws.send(
    JSON.stringify({
      type: 'stamp-loudness-measure-all'
    })
  );
};

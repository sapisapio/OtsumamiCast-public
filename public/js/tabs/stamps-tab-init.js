import { stampViewConfig, saveStampViewPreference } from '../stamp-view-preferences.js';
import { refreshAppStamps, addAppStamp } from '../stamps-app.js';
// js/tabs/stamps-tab-init.js
// スタンプタブ専用の初期化処理

import { initStampSizeControls } from '../stamps.js';
import { initHostStampMonitor } from '../stamp-monitor/host.js';

/**
 * スタンプタブの初期化
 * タブが読み込まれた後に必ず実行される
 */
export function initStampsTab() {
  console.log('[StampsTab] 初期化開始');
  initHostStampMonitor();
  refreshAppStamps();
  
  // スライダーイベントの設定
  initSliders();
  
  // 設定の読み込み
  loadStampSettings();
  window.otsumamiStamp?.renderCategoryUI?.();
  window.addEventListener('websocket-message', event => {
    if (event.detail?.type === 'stamp-config' && window.otsumamiRole === 'viewer') { updateHostSettingsSectionVisibility(); loadStampSettings(); }
  });
  
  // ホスト設定セクションの表示制御
  updateHostSettingsSectionVisibility();
  
  // ロール変更イベントのリスナー登録
  window.addEventListener('otsumamiRoleChanged', () => { updateHostSettingsSectionVisibility(); loadStampSettings(); });
  
  // ★ 追加：既に受信済みのスタンプリストを再描画
  if (window.otsumamiStamp && typeof window.otsumamiStamp.renderStampList === 'function') {
    console.log('[StampsTab] スタンプリストを再描画');
    window.otsumamiStamp.renderStampList();
    
    // 最近使ったスタンプも再描画
    if (typeof window.otsumamiStamp.renderRecentStamps === 'function') {
      window.otsumamiStamp.renderRecentStamps();
    }
  }
  
  // ★ スタンプ管理UIのイベント設定
  initStampPanels();
  initStampManagementUI();
  initStampFolderImport();
  initStampCastImport();
  initStaticThumbnailPreviewControl();
  initThumbnailHoverZoomControl();
  initVideoStampAntiSpamControl();
  initVideoStampAntiSpamModeControl();
  initVideoStampNormalizeControl();
  initVideoStampNormalizeModeControl();

  if (window.otsumamiStamp && typeof window.otsumamiStamp.initStampDom === 'function') {
    window.otsumamiStamp.initStampDom();
  } else {
    initStampSizeControls();
  }
  
  console.log('[StampsTab] 初期化完了');
}

/**
 * スライダーのイベント設定
 */
function initSliders() {
  // ファイルサイズスライダー
  const maxFileSize = document.getElementById('maxFileSize');
  if (maxFileSize) {
    maxFileSize.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('fileSizeValue').textContent = value;
      document.getElementById('fileSizeDisplay').textContent = `${value} MB`;
    });
  }

  // 最大スタンプ数スライダー
  const maxStampSlider = document.getElementById('maxStampSlider');
  if (maxStampSlider) {
    maxStampSlider.addEventListener('input', (e) => {
      const value = parseInt(e.target.value);
      let displayText;
      
      if (value === 1100) {
        displayText = '無制限';
        document.getElementById('stampCountValue').textContent = '無制限';
      } else {
        displayText = `${value}個`;
        document.getElementById('stampCountValue').textContent = value;
      }
      
      document.getElementById('stampCountDisplay').textContent = displayText;
    });
  }

  // 5分間のスタンプ追加上限スライダー
  const stampAddLimitSlider = document.getElementById('stampAddLimitSlider');
  if (stampAddLimitSlider) {
    stampAddLimitSlider.addEventListener('input', (e) => {
      const value = parseInt(e.target.value);
      if (value === 101) {
        document.getElementById('stampAddLimitValue').textContent = '無制限';
        document.getElementById('stampAddLimitDisplay').textContent = '無制限';
      } else {
        document.getElementById('stampAddLimitValue').textContent = value;
        document.getElementById('stampAddLimitDisplay').textContent = `${value}件 / 5分`;
      }
    });
  }

  // 動画スタンプ音量スライダー
  const videoStampVolume = document.getElementById('videoStampVolume');
  if (videoStampVolume) {
    videoStampVolume.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('videoVolumeValue').textContent = value;
      document.getElementById('videoVolumeDisplay').textContent = `${value}%`;
    });
  }

  // スタンプ表示時間スライダー
  const stampDuration = document.getElementById('stampDuration');
  if (stampDuration) {
    stampDuration.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('stampDurationValue').textContent = value;
      document.getElementById('stampDurationDisplay').textContent = `${value}秒`;
    });
  }

  // 分間スタンプ表示回数スライダー（0=表示停止 / 無制限は別チェックボックス）
  const broadcastRateSlider = document.getElementById('stampBroadcastRateSlider');
  const broadcastRateUnlimited = document.getElementById('stampBroadcastRateUnlimited');
  const updateBroadcastRateDisplay = () => {
    const valueLabel = document.getElementById('stampBroadcastRateValue');
    const display = document.getElementById('stampBroadcastRateDisplay');
    if (!broadcastRateSlider || !valueLabel || !display) return;
    if (broadcastRateUnlimited && broadcastRateUnlimited.checked) {
      valueLabel.textContent = '無制限';
      display.textContent = '無制限';
      broadcastRateSlider.disabled = true;
      return;
    }
    broadcastRateSlider.disabled = false;
    const value = parseInt(broadcastRateSlider.value, 10) || 0;
    valueLabel.textContent = String(value);
    display.textContent = value === 0 ? '0回/分（スタンプ表示を停止）' : `${value}回/分`;
  };
  window.updateStampBroadcastRateDisplay = updateBroadcastRateDisplay;
  if (broadcastRateSlider) {
    broadcastRateSlider.addEventListener('input', updateBroadcastRateDisplay);
  }
  if (broadcastRateUnlimited) {
    broadcastRateUnlimited.addEventListener('change', updateBroadcastRateDisplay);
  }


  // スタンプ規定サイズスライダー
  const stampBaseSizeSlider = document.getElementById('stampBaseSizeSlider');
  if (stampBaseSizeSlider) {
    stampBaseSizeSlider.addEventListener('input', (e) => {
      const value = e.target.value;
      const label = document.getElementById('stampBaseSizeLabel');
      const display = document.getElementById('stampBaseSizeDisplay');
      if (label) label.textContent = value;
      if (display) display.textContent = `${value}px`;
    });
  }

  // 着信音音量スライダー
  const stampSoundVolume = document.getElementById('stampSoundVolume');
  if (stampSoundVolume) {
    stampSoundVolume.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('soundVolumeValue').textContent = value;
      document.getElementById('soundVolumeDisplay').textContent = `${value}%`;
    });
  }
}

/**
 * 設定を読み込む
 */
async function loadStampSettings() {
  try {
    const isViewer = (window.state?.role || window.otsumamiRole) === 'viewer';
    const data = isViewer
      ? { success: true, config: window.otsumamiRemoteStampConfig || {} }
      : await (await fetch('/api/stamp-config')).json();

    if (data.success) {
      const config = stampViewConfig(data.config);
      
      // ファイルサイズを設定
      if (config.maxFileSize !== undefined) {
        document.getElementById('maxFileSize').value = config.maxFileSize || 5;
        document.getElementById('fileSizeValue').textContent = config.maxFileSize || 5;
        document.getElementById('fileSizeDisplay').textContent = `${config.maxFileSize || 5} MB`;
      }
      
      // 最大スタンプ数を設定
      let stampValue = 100;
      if (config.maxStampCount === 'unlimited' || config.maxStampCount === 0) {
        stampValue = 1100;
        document.getElementById('stampCountValue').textContent = '無制限';
        document.getElementById('stampCountDisplay').textContent = '無制限';
      } else if (config.maxStampCount) {
        stampValue = config.maxStampCount;
        document.getElementById('stampCountValue').textContent = stampValue;
        document.getElementById('stampCountDisplay').textContent = `${stampValue}個`;
      }
      document.getElementById('maxStampSlider').value = stampValue;
      
      // 5分間のスタンプ追加上限を設定
      let addLimitValue = 5;
      if (config.maxStampAddsPer5Min === 0) {
        addLimitValue = 101;
        document.getElementById('stampAddLimitValue').textContent = '無制限';
        document.getElementById('stampAddLimitDisplay').textContent = '無制限';
      } else if (Number.isInteger(config.maxStampAddsPer5Min)) {
        addLimitValue = config.maxStampAddsPer5Min;
        document.getElementById('stampAddLimitValue').textContent = addLimitValue;
        document.getElementById('stampAddLimitDisplay').textContent = `${addLimitValue}件 / 5分`;
      } else {
        document.getElementById('stampAddLimitValue').textContent = addLimitValue;
        document.getElementById('stampAddLimitDisplay').textContent = `${addLimitValue}件 / 5分`;
      }
      document.getElementById('stampAddLimitSlider').value = addLimitValue;
      
      // パスワードを設定
      if (config.discordPassword) {
        document.getElementById('discordPassword').value = config.discordPassword;
      }
      
      // リスナーのスタンプ追加権限を設定
      const permission = config.listenerAddPermission || 'host-only';
      const permissionRadio = [...document.querySelectorAll('input[name="listenerPermission"]')].find(el => el.value === permission);
      if (permissionRadio) {
        permissionRadio.checked = true;
      } else {
        // 画面にない値（古い版の値など）は、どれにも印を付けない。「適用」しても上書きしない
        document.querySelectorAll('input[name="listenerPermission"]').forEach(el => { el.checked = false; });
      }

      // 一覧の1ページの件数と、リスナーのカテゴリ操作（どちらも配信者が決めて全員に効く）
      const pageSize = [30, 50, 100, 0].includes(Number(config.stampListPageSize)) ? Number(config.stampListPageSize) : 30;
      const pageRadio = [...document.querySelectorAll('input[name="stampListPageSize"]')].find(el => Number(el.value) === pageSize);
      if (pageRadio) pageRadio.checked = true;
      window.otsumamiStampConfig = window.otsumamiStampConfig || {};
      window.otsumamiStampConfig.stampListPageSize = pageSize;
      const categoryPermission = ['none', 'create', 'both'].includes(config.listenerCategoryPermission) ? config.listenerCategoryPermission : 'none';
      const categoryRadio = [...document.querySelectorAll('input[name="listenerCategoryPermission"]')].find(el => el.value === categoryPermission);
      if (categoryRadio) categoryRadio.checked = true;
      
      const soundRadio = [...document.querySelectorAll('input[name="stampSound"]')].find(el => el.value === (config.stampSound || 'sound1'));
      if (soundRadio) soundRadio.checked = true;
      const soundVolume = document.getElementById('stampSoundVolume');
      if (soundVolume) soundVolume.value = config.stampSoundVolume ?? 50;
      const soundLabel = document.getElementById('soundVolumeValue');
      if (soundLabel) soundLabel.textContent = String(config.stampSoundVolume ?? 50);
      // 音量
      if (config.videoVolume !== undefined) {
        document.getElementById('videoStampVolume').value = config.videoVolume;
        document.getElementById('videoVolumeValue').textContent = config.videoVolume;
        document.getElementById('videoVolumeDisplay').textContent = `${config.videoVolume}%`;
      }
      
      // ミュート
      if (config.muteVideo !== undefined) {
        document.getElementById('muteVideoStamps').checked = config.muteVideo;
      }

      // 音量均一化
      const normalizeCheckbox = document.getElementById('videoStampNormalize');
      if (normalizeCheckbox) {
        normalizeCheckbox.checked = !!config.videoStampNormalize;
      }
      const normalizeMode = config.videoStampNormalizeMode === 'ffmpeg' ? 'ffmpeg' : 'realtime';
      const normalizeModeRadio = document.querySelector('input[name="videoStampNormalizeMode"][value="' + normalizeMode + '"]');
      if (normalizeModeRadio) {
        normalizeModeRadio.checked = true;
      }
      
      // 動画スタンプ連打防止
      const antiSpamCheckbox = document.getElementById('videoStampAntiSpam');
      if (antiSpamCheckbox) {
        antiSpamCheckbox.checked = !!config.videoStampAntiSpam;
      }
      const antiSpamMode = config.videoStampAntiSpamMode === 'replace' ? 'replace' : 'ignore';
      const antiSpamModeRadio = document.querySelector('input[name="videoStampAntiSpamMode"][value="' + antiSpamMode + '"]');
      if (antiSpamModeRadio) {
        antiSpamModeRadio.checked = true;
      }

      // ★ P2-J: 動画スタンプを最後まで再生
      const playToEndCheckbox = document.getElementById('stampVideoPlayToEnd');
      if (playToEndCheckbox) {
        playToEndCheckbox.checked = !!config.stampVideoPlayToEnd;
      }
      
      // 表示時間
      if (config.stampDuration !== undefined) {
        document.getElementById('stampDuration').value = config.stampDuration;
        document.getElementById('stampDurationValue').textContent = config.stampDuration;
        document.getElementById('stampDurationDisplay').textContent = `${config.stampDuration}秒`;
      }

      // 分間スタンプ表示回数（保存値の意味: 0=無制限 / -1=表示停止 / 1-1000=回数）
      const rateSlider = document.getElementById('stampBroadcastRateSlider');
      const rateUnlimited = document.getElementById('stampBroadcastRateUnlimited');
      if (config.maxStampBroadcastsPerMinute !== undefined && rateSlider && rateUnlimited) {
        const rate = Number(config.maxStampBroadcastsPerMinute);
        if (rate === 0) {
          rateUnlimited.checked = true;
        } else {
          rateUnlimited.checked = false;
          rateSlider.value = rate < 0 ? 0 : Math.min(1000, Math.max(0, rate));
        }
        if (typeof window.updateStampBroadcastRateDisplay === 'function') {
          window.updateStampBroadcastRateDisplay();
        }
      }

      const staticThumbCheckbox = document.getElementById('staticThumbnailPreview');
      if (staticThumbCheckbox) {
        staticThumbCheckbox.checked = !!config.staticThumbnailPreview;
      }
      if (
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.applyStaticThumbnailPreviewSetting === 'function'
      ) {
        window.otsumamiStamp.applyStaticThumbnailPreviewSetting(!!config.staticThumbnailPreview);
      }

      const hoverZoomCheckbox = document.getElementById('thumbnailHoverZoom');
      if (hoverZoomCheckbox) {
        hoverZoomCheckbox.checked = !!config.thumbnailHoverZoom;
      }
      if (
        window.otsumamiStamp &&
        typeof window.otsumamiStamp.applyThumbnailHoverZoomSetting === 'function'
      ) {
        window.otsumamiStamp.applyThumbnailHoverZoomSetting(!!config.thumbnailHoverZoom);
      }

      // 規定サイズ（オーバーレイ表示）
      if (config.stampBaseSize !== undefined) {
        const baseSlider = document.getElementById('stampBaseSizeSlider');
        const baseLabel = document.getElementById('stampBaseSizeLabel');
        const baseDisplay = document.getElementById('stampBaseSizeDisplay');
        if (baseSlider) baseSlider.value = config.stampBaseSize;
        if (baseLabel) baseLabel.textContent = `${config.stampBaseSize}`;
        if (baseDisplay) baseDisplay.textContent = `${config.stampBaseSize}px`;
        appPrefs.setItem('otsumamiStampBaseSize', config.stampBaseSize);
      }
      
      if (window.electronAPI && window.electronAPI.sendToOverlay) {
        window.electronAPI.sendToOverlay('send-stamp-sound', { sound: config.stampSound || 'sound1', volume: config.stampSoundVolume ?? 50 });
        window.electronAPI.sendToOverlay('send-video-volume', {
          volume: config.videoVolume ?? 50,
          muted: config.muteVideo ?? false
        });
        window.electronAPI.sendToOverlay('send-video-normalize', {
          enabled: !!config.videoStampNormalize,
          mode: normalizeMode
        });
        window.electronAPI.sendToOverlay('send-stamp-duration', {
          duration: config.stampDuration ?? 3,
          baseSize: config.stampBaseSize ?? 220,
          playToEnd: !!config.stampVideoPlayToEnd
        });
        window.electronAPI.sendToOverlay('send-video-anti-spam', {
          enabled: !!config.videoStampAntiSpam,
          mode: antiSpamMode
        });
      }

      console.log('⚙️ スタンプ設定を読み込みました:', config);
      setSettingsDirty(false);
      window.otsumamiStamp?.renderStampList?.();
    }
  } catch (error) {
    console.error('❌ スタンプ設定読み込み失敗:', error);
  }
}

// ---------- ファイルからの追加（本体だけ） ----------
// リスナーの画面には部品そのものを作らない。登録は本体のつなぎ口（stampAdmin）だけを通り、
// サーバーもファイルの追加は配信者（このPCの入口）からしか受け付けない。
function ensureLocalFileButton() {
  if (!window.electronAPI?.stampAdmin?.add || document.getElementById('stampLocalAdd')) return;
  const addButton = document.getElementById('stampUrlAddButton');
  if (!addButton) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.id = 'stampLocalAdd';
  input.accept = 'image/*,video/mp4,video/webm';
  input.hidden = true;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'su-b su-small';
  button.dataset.stampAct = 'pick-file';
  button.textContent = 'ファイルから';
  addButton.after(input, button);

  input.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file || !window.electronAPI?.stampAdmin) return;
    const validTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm'];
    if (!validTypes.includes(file.type)) {
      alert('対応形式: PNG, JPEG, GIF, WebP, MP4, WebM');
      input.value = '';
      return;
    }
    const sizeMB = (file.size / 1024 / 1024).toFixed(2);
    if (file.size > 100 * 1024 * 1024 && !confirm(`ファイルサイズが ${sizeMB}MB と大きいですが、追加しますか？\n（ストレージを消費します）`)) {
      input.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const result = reader.result;
      const base64 = typeof result === 'string' ? result.split(',')[1] || '' : '';
      input.value = '';
      if (!base64) return;
      if (await addAppStamp('file', { filename: file.name, fileData: base64 })) {
        console.log(`✅ ローカルスタンプ送信: ${file.name} (${sizeMB}MB)`);
      }
    };
    reader.readAsDataURL(file);
  });
}

// ---------- 設定の帯：目次・未保存の印・試聴 ----------
let currentSettingsPage = 'view';
let settingsDirty = false;

function isHostUi() {
  const r = window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';
  return r === 'host' && !!window.electronAPI?.stampAdmin;
}

// 「適用」で保存する項目を変えたら、設定ボタンと適用ボタンの横に印を出す
function setSettingsDirty(dirty) {
  settingsDirty = !!dirty && isHostUi();
  const mark = document.getElementById('stampSettingsDirty');
  if (mark) mark.hidden = !settingsDirty;
  const note = document.getElementById('stampSettingsFootNote');
  if (note) note.textContent = settingsDirty
    ? 'まだ保存していない変更があります。「適用」で保存し、リスナーにも送られます。'
    : '配信者の設定は「適用」で保存し、リスナーにも送られます。';
}

// すぐ保存される項目（変えた時点で効く）。これ以外は「適用」まで保存しない
const IMMEDIATE_SETTINGS = new Set(['staticThumbnailPreview', 'thumbnailHoverZoom', 'videoStampAntiSpam', 'videoStampAntiSpamMode', 'videoStampNormalize', 'videoStampNormalizeMode', 'stampPreviewSizeOption']);

function showSettingsPage(name) {
  const host = isHostUi();
  const visible = (node) => !node.hasAttribute('data-stamp-host-only') || host;
  const nav = document.querySelectorAll('#stampSettingsNav button');
  if (![...nav].some(b => b.dataset.page === name && visible(b))) name = 'view';
  currentSettingsPage = name;
  nav.forEach(b => { b.hidden = !visible(b); b.setAttribute('aria-current', String(b.dataset.page === name)); });
  document.querySelectorAll('#stampSettingsPanel .su-set-page').forEach(sec => { sec.hidden = sec.dataset.page !== name || !visible(sec); });
  if (name === 'cats' && host) window.otsumamiWS?.sendStampCategoryHistoryRequest?.();
}

// 閉じる前に、保存していない変更を捨ててよいか聞く。捨てるときは保存済みの値に戻す
function confirmLeaveSettings() {
  if (!settingsDirty) return true;
  if (!confirm('設定に保存していない変更があります。保存せずに閉じますか？')) return false;
  loadStampSettings();
  return true;
}

function setSettingsOpen(open) {
  const panel = document.getElementById('stampSettingsPanel');
  const button = document.getElementById('stampSettingsToggleBtn');
  if (!panel) return;
  panel.hidden = !open;
  if (button) button.setAttribute('aria-pressed', String(open));
  if (open) showSettingsPage(currentSettingsPage);
}

function initStampPanels() {
  const sortButton = document.getElementById('stampEditToggleBtn');
  const settingsButton = document.getElementById('stampSettingsToggleBtn');
  const panel = document.getElementById('stampSettingsPanel');
  if (!sortButton || !settingsButton || !panel || panel.dataset.suBound) return;
  panel.dataset.suBound = '1';

  if (document.body.hasAttribute('data-stamp-workspace')) {
    const recent = document.getElementById('stampRecentPanel');
    const recentButton = document.getElementById('stampRecentToggle');
    recent.hidden = true;
    recentButton.hidden = false;
    for (const button of [recentButton, document.getElementById('stampUploadToggle')]) {
      const section = document.getElementById(button.getAttribute('aria-controls'));
      button.addEventListener('click', () => {
        section.hidden = !section.hidden;
        button.setAttribute('aria-expanded', String(!section.hidden));
      });
    }
  }

  sortButton.addEventListener('click', () => {
    const r = window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';
    if (r !== 'host' && r !== 'viewer') { alert('スタンプの整理に接続してください'); return; }
    const on = !window.otsumamiStamp?.isSorting?.();
    if (on && !panel.hidden) {
      if (!confirmLeaveSettings()) return;
      setSettingsOpen(false);
    }
    window.otsumamiStamp?.setSorting?.(on);
  });
  settingsButton.addEventListener('click', () => {
    const open = panel.hidden;
    if (!open && !confirmLeaveSettings()) return;
    if (open && window.otsumamiStamp?.isSorting?.()) window.otsumamiStamp.setSorting(false);
    setSettingsOpen(open);
  });
  document.getElementById('stampSettingsNav')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-page]');
    if (b) showSettingsPage(b.dataset.page);
  });
  // 「適用」で保存する項目を変えたら印を付ける
  const markDirty = (e) => {
    const input = e.target;
    if (!input.matches('input, select') || !input.closest('#hostStampSettingsSection')) return;
    if (IMMEDIATE_SETTINGS.has(input.id) || IMMEDIATE_SETTINGS.has(input.name)) return;
    if (input.id === 'newCategoryLabel') return;
    setSettingsDirty(true);
  };
  panel.addEventListener('input', markDirty);
  panel.addEventListener('change', markDirty);

  // 「カテゴリ」ページを開いている間は、一覧が変わったら履歴も取り直す（リスナーの操作も出るように）
  let historyTimer = null;
  window.addEventListener('websocket-message', (event) => {
    if (!['stamp-list-changed', 'stamp-list'].includes(event.detail?.type)) return;
    if (panel.hidden || currentSettingsPage !== 'cats' || !isHostUi()) return;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => window.otsumamiWS?.sendStampCategoryHistoryRequest?.(), 500);
  });

  document.getElementById('stampSelPage')?.addEventListener('click', () => window.otsumamiStamp?.selectCurrentPage?.());
  document.getElementById('stampSelClear')?.addEventListener('click', () => window.otsumamiStamp?.clearStampSelection?.());

  // 着信音の試聴：このPCで、選んだ音と音量で鳴らす（配信画面には出ない）
  let testAudio = null;
  document.getElementById('stampSoundTestButton')?.addEventListener('click', () => {
    const pick = document.querySelector('input[name="stampSound"]:checked')?.value || 'sound1';
    const name = pick === 'random' ? `sound${1 + Math.floor(Math.random() * 4)}` : pick;
    if (!/^sound[1-4]$/.test(name)) return;
    if (testAudio) testAudio.pause();
    testAudio = new Audio(`sounds/${name}.mp3`);
    testAudio.volume = Math.min(1, Math.max(0, Number(document.getElementById('stampSoundVolume')?.value ?? 50) / 100));
    testAudio.play().catch(() => window.otsumamiStamp?.showStampToast?.('音を鳴らせませんでした'));
    if (pick === 'random') window.otsumamiStamp?.showStampToast?.(`ランダム：今回は ${name.replace('sound', '')} 番`);
  });

  // 新しいカテゴリ（設定の「カテゴリ」ページ）
  const newLabel = document.getElementById('newCategoryLabel');
  const newCount = document.getElementById('newCategoryCount');
  newLabel?.addEventListener('input', () => { if (newCount) newCount.textContent = `${[...newLabel.value.trim()].length}/7`; });
  newLabel?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('addCategoryBtn')?.click(); } });
}

/**
 * ホスト設定セクションの表示制御
 */
function updateHostSettingsSectionVisibility() {
  initHostStampMonitor();
  refreshAppStamps();
  if (!document.getElementById('stampUi')) return;

  // ロール情報を取得
  const currentRole = window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';

  const host = currentRole === 'host' && !!window.electronAPI?.stampAdmin;
  document.querySelectorAll('#tab-stamps [data-stamp-host-only]').forEach((node) => { node.hidden = !host; });
  // ホスト設定は配信者だけ。リスナーの画面では開かない
  if (!host) setSettingsOpen(false);
  // スタンプの追加は、配信者と、追加を許されたリスナーだけ（一覧の上の枠に出す）
  const canAdd = host || ['discord-only', 'discord-and-other'].includes(window.otsumamiRemoteStampConfig?.listenerAddPermission);
  for (const id of ['stampUrlAddRow', 'stampUrlHelpText']) { const node = document.getElementById(id); if (node) node.hidden = !canAdd; }
  const upload = document.getElementById('stampUploadPanel');
  const uploadButton = document.getElementById('stampUploadToggle');
  const compact = document.body.hasAttribute('data-stamp-workspace');
  if (uploadButton) {
    uploadButton.hidden = !compact || !canAdd;
    if (!canAdd) uploadButton.setAttribute('aria-expanded', 'false');
  }
  if (upload) upload.hidden = !canAdd || (compact && uploadButton?.getAttribute('aria-expanded') !== 'true');
  // 配信者がパスワードを決めているときだけ、リスナーにパスワード欄を出す
  const password = document.getElementById('stampAddPassword');
  if (password) password.hidden = host || !window.otsumamiRemoteStampConfig?.passwordRequired;
  // カテゴリの削除：配信者と、削除を許されたリスナーだけ（整理の帯の中）
  const categoryDelete = document.getElementById('stampCategoryDeleteButton');
  if (categoryDelete) categoryDelete.hidden = !window.otsumamiStamp?.canDeleteCategory?.();
  if (host) ensureLocalFileButton();
  showSettingsPage(currentSettingsPage);
  window.otsumamiStamp?.renderStampList?.();

  console.log('[StampsTab] ロール表示更新:', currentRole);
}

/**
 * 設定へスロール（グローバル関数として公開）
 */
// スタンプタブのボタン（HTML に onclick を書かず、ここでまとめて受ける。
// リスナーの参加画面は、埋め込みのスクリプトを動かさない設定（CSP）にしているため）
document.addEventListener('click', (event) => {
  const act = event.target.closest('[data-stamp-act]')?.dataset.stampAct;
  if (act === 'scroll-settings') window.scrollToSettings();
  else if (act === 'pick-file') document.getElementById('stampLocalAdd')?.click();
  else if (act === 'save-all') window.saveAllSettings();
});

// 設定の帯を開いて見せる（以前は下の設定欄までスクロールしていた）
window.scrollToSettings = function() {
  const tools = document.getElementById('stampTools');
  if (tools) tools.open = true;
  const panel = document.getElementById('stampSettingsPanel');
  if (panel?.hidden) document.getElementById('stampSettingsToggleBtn')?.click();
  panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

/**
 * すべての設定を保存（グローバル関数として公開）
 */
window.saveAllSettings = async function() {
  const fileSize = parseInt(document.getElementById('maxFileSize').value);
  const stampCountSlider = parseInt(document.getElementById('maxStampSlider').value);
  const stampCount = stampCountSlider === 1100 ? 'unlimited' : stampCountSlider;
  const stampAddLimitSlider = parseInt(document.getElementById('stampAddLimitSlider').value);
  const maxStampAddsPer5Min = stampAddLimitSlider === 101 ? 0 : stampAddLimitSlider;
  // 知らない値が保存されていて、どれにも印が付いていないときは、追加権限は送らずに今の値を残す
  const permission = document.querySelector('input[name="listenerPermission"]:checked')?.value || null;
  const pageSizeValue = document.querySelector('input[name="stampListPageSize"]:checked')?.value;
  const categoryPermission = document.querySelector('input[name="listenerCategoryPermission"]:checked')?.value;
  const password = document.getElementById('discordPassword').value.trim();
  const videoVolume = parseInt(document.getElementById('videoStampVolume').value);
  const muteVideo = document.getElementById('muteVideoStamps').checked;
  const videoStampNormalize = !!document.getElementById('videoStampNormalize')?.checked;
  const videoStampNormalizeMode = document.querySelector('input[name="videoStampNormalizeMode"]:checked')?.value === 'ffmpeg' ? 'ffmpeg' : 'realtime';
  const stampDuration = parseInt(document.getElementById('stampDuration').value);
  const stampSound = document.querySelector('input[name="stampSound"]:checked').value;
  const stampSoundVolume = parseInt(document.getElementById('stampSoundVolume').value);
  const stampBaseSize = parseInt(document.getElementById('stampBaseSizeSlider')?.value || '220', 10);
  const staticThumbnailPreview = !!document.getElementById('staticThumbnailPreview')?.checked;
  const thumbnailHoverZoom = !!document.getElementById('thumbnailHoverZoom')?.checked;
  const videoStampAntiSpam = !!document.getElementById('videoStampAntiSpam')?.checked;
  const videoStampAntiSpamMode = document.querySelector('input[name="videoStampAntiSpamMode"]:checked')?.value === 'replace' ? 'replace' : 'ignore';
  const stampVideoPlayToEnd = !!document.getElementById('stampVideoPlayToEnd')?.checked;
  // 分間スタンプ表示回数: 無制限→0（サーバー既存表現）/ スライダー0→-1（表示停止）/ 1-1000→そのまま
  const broadcastRateUnlimited = !!document.getElementById('stampBroadcastRateUnlimited')?.checked;
  const broadcastRateValue = parseInt(document.getElementById('stampBroadcastRateSlider')?.value || '120', 10);
  const maxStampBroadcastsPerMinute = broadcastRateUnlimited ? 'unlimited' : (broadcastRateValue === 0 ? -1 : broadcastRateValue);

  try {
    // 権限設定を保存
    if (permission) {
      const permissionResponse = await fetch('/api/stamp-config/listener-permission', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permission })
      });
      if (!permissionResponse.ok) {
        throw new Error('権限設定の保存に失敗しました');
      }
    }
    const listFields = {};
    if (pageSizeValue !== undefined) listFields.stampListPageSize = Number(pageSizeValue);
    if (categoryPermission) listFields.listenerCategoryPermission = categoryPermission;
    
    // その他の設定を保存
    const response = await fetch('/api/stamp-config/save-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxFileSize: fileSize,
        maxStampCount: stampCount,
        maxStampAddsPer5Min: maxStampAddsPer5Min,
        discordPassword: password || null,
        videoVolume: videoVolume,
        muteVideo: muteVideo,
        videoStampNormalize: videoStampNormalize,
        videoStampNormalizeMode: videoStampNormalizeMode,
        stampDuration: stampDuration,
        stampBaseSize: stampBaseSize,
        stampSound,
        stampSoundVolume,
        staticThumbnailPreview: staticThumbnailPreview,
        thumbnailHoverZoom: thumbnailHoverZoom,
        videoStampAntiSpam: videoStampAntiSpam,
        videoStampAntiSpamMode: videoStampAntiSpamMode,
        stampVideoPlayToEnd: stampVideoPlayToEnd,
        maxStampBroadcastsPerMinute: maxStampBroadcastsPerMinute,
        ...listFields
      })
    });

    if (response.ok) {
      // 成功トーストを表示
      if (window.showToast) {
        window.showToast('設定を保存しました', 'success');
      } else {
        alert('設定を保存しました');
      }
      setSettingsDirty(false);
      if (listFields.stampListPageSize !== undefined) {
        window.otsumamiStampConfig = window.otsumamiStampConfig || {};
        window.otsumamiStampConfig.stampListPageSize = listFields.stampListPageSize;
        window.otsumamiStamp?.renderStampList?.();
      }
      
      // ★ オーバーレイに設定を送信
      if (window.electronAPI && window.electronAPI.sendToOverlay) {
        window.electronAPI.sendToOverlay('send-video-volume', {
          volume: videoVolume,
          muted: muteVideo
        });

        window.electronAPI.sendToOverlay('send-video-normalize', {
          enabled: videoStampNormalize,
          mode: videoStampNormalizeMode
        });
        
        window.electronAPI.sendToOverlay('send-stamp-duration', {
          duration: stampDuration,
          baseSize: stampBaseSize,
          playToEnd: stampVideoPlayToEnd
        });
        
        window.electronAPI.sendToOverlay('send-stamp-sound', {
          sound: stampSound,
          volume: stampSoundVolume
        });
        
        window.electronAPI.sendToOverlay('send-video-anti-spam', {
          enabled: videoStampAntiSpam,
          mode: videoStampAntiSpamMode
        });
      }
    } else {
      if (window.showToast) {
        window.showToast('保存に失敗しました', 'error');
      } else {
        alert('保存に失敗しました');
      }
    }
  } catch (error) {
    if (window.showToast) {
      window.showToast('エラーが発生しました', 'error');
    } else {
      alert('エラーが発生しました');
    }
    console.error(error);
  }
};

function initStaticThumbnailPreviewControl() {
  const checkbox = document.getElementById('staticThumbnailPreview');
  if (!checkbox || !window.electronAPI) return;

  checkbox.addEventListener('change', async () => {
    const enabled = checkbox.checked;

    if (
      window.otsumamiStamp &&
      typeof window.otsumamiStamp.applyStaticThumbnailPreviewSetting === 'function'
    ) {
      window.otsumamiStamp.applyStaticThumbnailPreviewSetting(enabled);
      window.otsumamiStamp.renderRecentStamps();
      window.otsumamiStamp.renderStampList();
    }

    if (window.state?.role !== 'host') return;
    try {
      await fetch('/api/stamp-config/save-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ staticThumbnailPreview: enabled })
      });
    } catch (error) {
      console.error('負荷軽減モード設定の保存に失敗:', error);
    }
  });
}

function initThumbnailHoverZoomControl() {
  const checkbox = document.getElementById('thumbnailHoverZoom');
  if (!checkbox) return;

  checkbox.addEventListener('change', async () => {
    const enabled = checkbox.checked;

    if (
      window.otsumamiStamp &&
      typeof window.otsumamiStamp.applyThumbnailHoverZoomSetting === 'function'
    ) {
      window.otsumamiStamp.applyThumbnailHoverZoomSetting(enabled);
      window.otsumamiStamp.renderRecentStamps();
      window.otsumamiStamp.renderStampList();
    }

    if (!window.electronAPI) { saveStampViewPreference('thumbnailHoverZoom', enabled); return; }
    if (window.state?.role !== 'host') return;
    try {
      await fetch('/api/stamp-config/save-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thumbnailHoverZoom: enabled })
      });
    } catch (error) {
      console.error('ホバー拡大設定の保存に失敗:', error);
    }
  });
}

function initVideoStampAntiSpamControl() {
  const checkbox = document.getElementById('videoStampAntiSpam');
  if (!checkbox) return;

  checkbox.addEventListener('change', async () => {
    const enabled = checkbox.checked;
    const mode = getVideoStampAntiSpamMode();

    if (window.otsumamiRole !== 'host') return;
    try {
      await fetch('/api/stamp-config/save-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoStampAntiSpam: enabled, videoStampAntiSpamMode: mode })
      });
      if (window.electronAPI && window.electronAPI.sendToOverlay) {
        window.electronAPI.sendToOverlay('send-video-anti-spam', { enabled, mode });
      }
    } catch (error) {
      console.error('連打防止設定の保存に失敗:', error);
    }
  });
}

function getVideoStampNormalizeMode() {
  const checked = document.querySelector('input[name="videoStampNormalizeMode"]:checked');
  return checked && checked.value === 'ffmpeg' ? 'ffmpeg' : 'realtime';
}

function initVideoStampNormalizeControl() {
  const checkbox = document.getElementById('videoStampNormalize');
  if (!checkbox) return;

  checkbox.addEventListener('change', async () => {
    const enabled = checkbox.checked;
    const mode = getVideoStampNormalizeMode();

    if (window.electronAPI && window.electronAPI.sendToOverlay) {
      window.electronAPI.sendToOverlay('send-video-normalize', { enabled, mode });
    }

    if (window.otsumamiRole !== 'host') return;
    try {
      await fetch('/api/stamp-config/save-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoStampNormalize: enabled, videoStampNormalizeMode: mode })
      });
    } catch (error) {
      console.error('音量均一化設定の保存に失敗:', error);
    }
  });
}

function initVideoStampNormalizeModeControl() {
  const radios = document.querySelectorAll('input[name="videoStampNormalizeMode"]');
  if (!radios.length) return;

  radios.forEach((radio) => {
    radio.addEventListener('change', async () => {
      if (!radio.checked) return;
      const mode = getVideoStampNormalizeMode();
      const enabled = !!document.getElementById('videoStampNormalize')?.checked;

      if (window.electronAPI && window.electronAPI.sendToOverlay) {
        window.electronAPI.sendToOverlay('send-video-normalize', { enabled, mode });
      }

      if (window.otsumamiRole !== 'host') return;
      try {
        await fetch('/api/stamp-config/save-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoStampNormalizeMode: mode })
        });
      } catch (error) {
        console.error('均一化計測方式の保存に失敗:', error);
      }
    });
  });
}

function getVideoStampAntiSpamMode() {
  const checked = document.querySelector('input[name="videoStampAntiSpamMode"]:checked');
  return checked && checked.value === 'replace' ? 'replace' : 'ignore';
}

function initVideoStampAntiSpamModeControl() {
  const radios = document.querySelectorAll('input[name="videoStampAntiSpamMode"]');
  if (!radios.length) return;

  radios.forEach((radio) => {
    radio.addEventListener('change', async () => {
      if (!radio.checked) return;
      const mode = getVideoStampAntiSpamMode();
      const enabled = !!document.getElementById('videoStampAntiSpam')?.checked;

      if (window.otsumamiRole !== 'host') return;
      try {
        await fetch('/api/stamp-config/save-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoStampAntiSpamMode: mode })
        });
        if (window.electronAPI && window.electronAPI.sendToOverlay) {
          window.electronAPI.sendToOverlay('send-video-anti-spam', { enabled, mode });
        }
      } catch (error) {
        console.error('連打防止の挙動設定の保存に失敗:', error);
      }
    });
  });
}

/**
 * フォルダに残っているスタンプを、本体からまとめて一覧に戻す。
 */
function initStampFolderImport() {
  const button = document.getElementById('stampImportFolderButton');
  const status = document.getElementById('stampImportFolderStatus');
  const api = window.electronAPI?.stampAdmin;
  if (!button || !status || !api?.importFolder) return;

  button.addEventListener('click', async () => {
    if (button.disabled || !confirm('stamps フォルダに残っている未登録のスタンプを一覧に追加します。削除したスタンプの本体が残っている場合も追加されます。続けますか？')) return;
    button.disabled = true;
    status.textContent = 'スタンプを確認して追加しています…';
    try {
      const result = await api.importFolder();
      status.textContent = result.added || result.skipped || result.failed || result.limited
        ? '追加 ' + result.added + '件・登録済みID ' + result.skipped + '件・読み込み不可 ' + result.failed + '件・件数上限 ' + result.limited + '件'
        : '追加できる未登録スタンプはありません。';
    } catch {
      status.textContent = '一覧の保存に失敗しました。追加済みの分は一覧で確認できます。';
    } finally {
      await refreshAppStamps();
      button.disabled = false;
    }
  });
}

function initStampCastImport() {
  const button = document.getElementById('stampImportCastButton');
  const status = document.getElementById('stampImportCastStatus');
  const api = window.electronAPI?.stampAdmin;
  if (!button || !status || !api?.importStampCast) return;
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    const off = api.onStampCastProgress(({ processed, total }) => {
      status.textContent = `取り込み中 ${processed} / ${total}件`;
    });
    try {
      const result = await api.importStampCast();
      if (result) status.textContent = `追加 ${result.added}件・取り込み済み ${result.skipped}件・読み込み不可 ${result.failed}件・新規カテゴリ ${result.tagsAdded}件`;
    } catch (error) {
      status.textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      off();
      await refreshAppStamps();
      button.disabled = false;
    }
  });
}

/**
 * スタンプ管理UIのイベント設定
 */
function initStampManagementUI() {
  // stamps.jsから移植した初期化処理
  const addBtn = document.getElementById('stampUrlAddButton');
  const urlInput = document.getElementById('stampUrlInput');
  const dropZone = document.getElementById('stampUrlDropZone');
  const editBtn = document.getElementById('stampEditToggleBtn');
  const deleteBtn = document.getElementById('stampDeleteButton');
  const thumbRebuildSelectedBtn = document.getElementById('stampThumbRebuildSelectedButton');
  const thumbRebuildAllBtn = document.getElementById('stampThumbRebuildAllButton');
  const thumbRebuildProgressText = document.getElementById('stampThumbRebuildProgressText');

  const setThumbRebuildProgress = (progress) => {
    if (!thumbRebuildProgressText) return;
    const scopeLabel = progress.scope === 'selected' ? '選択' : '全件';
    const current = Number(progress.current || 0);
    const total = Number(progress.total || 0);
    const status = progress.status || 'progress';

    if (status === 'start') {
      thumbRebuildProgressText.style.display = 'block';
      thumbRebuildProgressText.textContent = `サムネイル再生成を開始しました（${scopeLabel}）`;
      if (thumbRebuildSelectedBtn) thumbRebuildSelectedBtn.disabled = true;
      if (thumbRebuildAllBtn) thumbRebuildAllBtn.disabled = true;
      return;
    }

    if (status === 'progress') {
      thumbRebuildProgressText.style.display = 'block';
      thumbRebuildProgressText.textContent = `サムネイル再生成中（${scopeLabel}）: ${current}/${total}`;
      return;
    }

    if (status === 'done') {
      thumbRebuildProgressText.textContent =
        `サムネイル再生成完了（${scopeLabel}）: 成功${progress.successCount || 0}件 / 失敗${progress.failCount || 0}件`;
      if (thumbRebuildSelectedBtn) thumbRebuildSelectedBtn.disabled = false;
      if (thumbRebuildAllBtn) thumbRebuildAllBtn.disabled = false;
      setTimeout(() => {
        if (!thumbRebuildProgressText) return;
        thumbRebuildProgressText.style.display = 'none';
        thumbRebuildProgressText.textContent = '';
      }, 3000);
      return;
    }
  };

  window.otsumamiStamp = window.otsumamiStamp || {};
  window.otsumamiStamp.updateThumbRegenerateProgress = setThumbRebuildProgress;

  // ==== ドロップエリアからの自動追加 ====
  if (dropZone && addBtn && urlInput) {
    const preventDefaults = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };

    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((eventName) => {
      dropZone.addEventListener(eventName, preventDefaults);
    });

    ['dragenter', 'dragover'].forEach((eventName) => {
      dropZone.addEventListener(eventName, () => {
        dropZone.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      dropZone.addEventListener(eventName, () => {
        dropZone.classList.remove('dragover');
      });
    });

    dropZone.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      if (!dt) return;

      const textData =
        dt.getData('text/uri-list') || dt.getData('text/plain') || '';
      if (!textData) return;

      const firstUrl = textData
        .split(/\s+/)
        .map((s) => s.trim())
        .find((s) => s.startsWith('http'));

      if (!firstUrl) return;

      urlInput.value = firstUrl;
      addBtn.click();
    });
  }

  // ==== URL追加ボタン ====
  if (addBtn && urlInput) {
    addBtn.addEventListener('click', async () => {
      const getCurrentRole = () => {
        return window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';
      };
      
      const r = getCurrentRole();
      let hostConfig = null;
      let viewerPassword = null;
      
      // リスナーの場合、ホスト設定を確認
      if (r === 'viewer') {
        try {
          const data = { success: !!window.otsumamiRemoteStampConfig, config: window.otsumamiRemoteStampConfig };
          
          if (!data.success) {
            alert('ホスト設定を取得できません');
            return;
          }
          
          hostConfig = data.config;
          
          if (hostConfig.listenerAddPermission === 'host-only') {
            alert('ホストがスタンプ追加を許可していません');
            return;
          }
          
          if (hostConfig.passwordRequired) {
            // 枠のパスワード欄（配信者がパスワードを決めているときだけ出る）
            const passwordField = document.getElementById('stampAddPassword');
            const passwordInput = passwordField?.value || '';
            if (!passwordInput) {
              alert('このスタンプを追加するにはパスワードが必要です。パスワード欄に入れてください。');
              passwordField?.focus();
              return;
            }

            viewerPassword = passwordInput;
          }
        } catch (error) {
          console.error('ホスト設定取得エラー:', error);
          alert('ホスト設定を確認できません');
          return;
        }
      } else if (r !== 'host') {
        alert('スタンプを追加するには、ホストに接続してください');
        return;
      }

      const url = urlInput.value.trim();
      if (!url) return;

      if (
        !url.startsWith('https://cdn.discordapp.com/') &&
        !url.startsWith('https://media.discordapp.net/')
      ) {
        alert('Discord CDN（cdn.discordapp.com / media.discordapp.net）のURLのみ追加できます');
        return;
      }

      if (
        !window.otsumamiWS ||
        typeof window.otsumamiWS.sendStampAddRequest !== 'function'
      ) {
        alert('配信者につながっていません。');
        return;
      }

      const added = await window.otsumamiWS.sendStampAddRequest(url, { password: viewerPassword });
      if (added !== false) urlInput.value = '';
    });
  }

  // ==== 整理の帯：削除・カテゴリの追加と解除（ドラッグできない画面用） ====
  // 選んだスタンプは stamps.js が持つ（ページやタブを移っても残る）
  const selectedStamps = () => window.otsumamiStamp?.getSelectedStampUrls?.() || [];
  const currentRole = () => window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';

  if (deleteBtn) {
    deleteBtn.addEventListener('click', () => {
      if (!window.otsumamiStamp?.isSorting?.()) return;
      if (currentRole() !== 'host') {
        alert('スタンプの削除は配信者だけができます');
        return;
      }
      if (typeof window.otsumamiWS?.sendStampDeleteRequest !== 'function') {
        alert('配信者につながっていません。');
        return;
      }
      const toDelete = selectedStamps();
      if (!toDelete.length) {
        alert('削除するスタンプを選んでください');
        return;
      }
      if (!confirm(`選んだ${toDelete.length}件のスタンプを削除します。\nこの操作は元に戻せません。続けますか？`)) return;
      window.otsumamiWS.sendStampDeleteRequest(toDelete);
      window.otsumamiStamp.clearStampSelection();
    });
  }

  const categorySelect = document.getElementById('stampCategorySelect');
  const categoryApplyBtn = document.getElementById('stampCategoryApplyButton');
  const categoryRemoveBtn = document.getElementById('stampCategoryRemoveButton');
  const applyCategory = (mode) => {
    const r = currentRole();
    if (r !== 'host' && r !== 'viewer') {
      alert('カテゴリを付けるには接続してください');
      return;
    }
    const categoryId = categorySelect?.value;
    if (!categoryId) {
      alert('カテゴリを選んでください');
      return;
    }
    const selected = selectedStamps();
    if (!selected.length) {
      window.otsumamiStamp?.showStampToast?.('先にスタンプを選んでください');
      return;
    }
    if (!window.otsumamiStamp?.checkCategoryBatch?.(selected)) return;
    const sent = mode === 'add'
      ? window.otsumamiWS?.sendStampCategoryAddToStamps?.(selected, categoryId)
      : window.otsumamiWS?.sendStampCategoryRemoveFromStamps?.(selected, categoryId);
    if (sent === false || !window.otsumamiWs || window.otsumamiWs.readyState !== WebSocket.OPEN) {
      alert('配信者につながっていません。');
      return;
    }
    window.otsumamiStamp.clearStampSelection();
  };
  categoryApplyBtn?.addEventListener('click', () => applyCategory('add'));
  categoryRemoveBtn?.addEventListener('click', () => applyCategory('remove'));
  // 選んでいるカテゴリそのものを消す（配信者と、削除を許されたリスナー）。スタンプは消えない
  document.getElementById('stampCategoryDeleteButton')?.addEventListener('click', () => {
    const id = categorySelect?.value;
    if (!id) {
      alert('カテゴリを選んでください');
      return;
    }
    window.otsumamiStamp?.deleteCategoryById?.(id);
  });

  // ==== 新しいカテゴリ（設定の「カテゴリ」ページ）：名前だけで作る。IDは自動 ====
  const addCategoryBtn = document.getElementById('addCategoryBtn');
  if (addCategoryBtn) {
    addCategoryBtn.addEventListener('click', () => {
      if (!window.otsumamiStamp?.canCreateCategory?.()) {
        alert('カテゴリを作れるのは配信者だけです');
        return;
      }
      const labelInput = document.getElementById('newCategoryLabel');
      if (window.otsumamiStamp.createCategory(labelInput?.value || '')) {
        labelInput.value = '';
        const count = document.getElementById('newCategoryCount');
        if (count) count.textContent = '0/7';
      }
    });
  }
  // ファイルからの追加は本体だけ（ensureLocalFileButton がその時だけ部品を作る）

  if (thumbRebuildSelectedBtn) {
    thumbRebuildSelectedBtn.addEventListener('click', () => {
      const getCurrentRole = () => {
        return window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';
      };

      const r = getCurrentRole();
      if (r !== 'host') {
        alert('サムネイル再生成はホストのみ可能です');
        return;
      }

      const selected = window.otsumamiStamp?.getSelectedStampUrls?.() || [];

      if (!selected.length) {
        alert('再生成するスタンプを選択してください');
        return;
      }

      const confirmed = confirm(`選択した${selected.length}件のサムネイルを再生成します。続行しますか？`);
      if (!confirmed) {
        return;
      }

      if (
        !window.otsumamiWS ||
        typeof window.otsumamiWS.sendStampThumbRebuildSelectedRequest !== 'function'
      ) {
        alert('スタンプ管理サーバに接続されていません。');
        return;
      }

      window.otsumamiWS.sendStampThumbRebuildSelectedRequest(selected);
    });
  }

  if (thumbRebuildAllBtn) {
    thumbRebuildAllBtn.addEventListener('click', () => {
      const getCurrentRole = () => {
        return window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';
      };

      const r = getCurrentRole();
      if (r !== 'host') {
        alert('サムネイル再生成はホストのみ可能です');
        return;
      }

      const confirmed = confirm('全スタンプのサムネイルを再生成します。件数が多いと時間がかかります。続行しますか？');
      if (!confirmed) {
        return;
      }

      if (
        !window.otsumamiWS ||
        typeof window.otsumamiWS.sendStampThumbRebuildAllRequest !== 'function'
      ) {
        alert('スタンプ管理サーバに接続されていません。');
        return;
      }

      window.otsumamiWS.sendStampThumbRebuildAllRequest();
    });
  }

  // ==== ラウドネス一括計測 ====
  const loudnessMeasureAllBtn = document.getElementById('stampLoudnessMeasureAllButton');
  const loudnessProgressText = document.getElementById('stampLoudnessProgressText');

  const setLoudnessProgress = (progress) => {
    if (!loudnessProgressText) return;
    const current = Number(progress.current || 0);
    const total = Number(progress.total || 0);
    const status = progress.status || 'progress';

    if (status === 'start') {
      loudnessProgressText.style.display = 'block';
      loudnessProgressText.textContent = '動画スタンプの音量計測を開始しました';
      if (loudnessMeasureAllBtn) loudnessMeasureAllBtn.disabled = true;
      return;
    }

    if (status === 'progress') {
      loudnessProgressText.style.display = 'block';
      loudnessProgressText.textContent = `音量計測中: ${current}/${total}`;
      return;
    }

    if (status === 'done') {
      loudnessProgressText.textContent =
        `音量計測完了: 成功${progress.successCount || 0}件 / 失敗${progress.failCount || 0}件`;
      if (loudnessMeasureAllBtn) loudnessMeasureAllBtn.disabled = false;
      setTimeout(() => {
        if (!loudnessProgressText) return;
        loudnessProgressText.style.display = 'none';
        loudnessProgressText.textContent = '';
      }, 5000);
      return;
    }
  };

  window.otsumamiStamp = window.otsumamiStamp || {};
  window.otsumamiStamp.updateLoudnessProgress = setLoudnessProgress;

  if (loudnessMeasureAllBtn) {
    loudnessMeasureAllBtn.addEventListener('click', () => {
      const getCurrentRole = () => {
        return window.state?.role || window.otsumamiRole || appPrefs.getItem('otsumami-role') || 'viewer';
      };

      if (getCurrentRole() !== 'host') {
        alert('音量の一括計測はホストのみ可能です');
        return;
      }

      const confirmed = confirm('動画スタンプの音量を一括計測します。件数が多いと時間がかかります。続行しますか？');
      if (!confirmed) {
        return;
      }

      if (
        !window.otsumamiWS ||
        typeof window.otsumamiWS.sendStampLoudnessMeasureAllRequest !== 'function'
      ) {
        alert('スタンプ管理サーバに接続されていません。');
        return;
      }

      window.otsumamiWS.sendStampLoudnessMeasureAllRequest();
    });
  }

  console.log('[StampsTab] スタンプ管理UIの初期化完了');
}

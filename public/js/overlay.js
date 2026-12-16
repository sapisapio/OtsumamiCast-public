// オーバーレイ:セットアップモードとリサイズ制御
const STAMP_DIR = 'stamps';  // メインウィンドウと同じ相対パスを想定
let setupMode = true;

// ★ 追加:現在のスタンプ倍率(スライダーの値)
let currentStampScale = 1;
let stampBaseSize = 220;

// ★ 追加:動画スタンプの音量設定
let videoStampVolume = 0.5; // 0.0 ~ 1.0
let videoStampMuted = false;
let stampDuration = 3000; // ミリ秒(デフォルト3秒)
// ★ 動画スタンプ連打防止
let videoStampAntiSpam = false;
let videoStampAntiSpamMode = 'ignore'; // 'ignore' | 'replace'
const activeVideoEntries = new Set();
// ★ P2-J: 動画スタンプを表示時間でなく動画長で最後まで再生する
let videoStampPlayToEnd = false;
// ★ P2-I: 画像スタンプの同時表示上限。多数のviewerが連打したときに
// オーバーレイが画像で埋め尽くされるのを防ぐ（超過分は古いものから消す）。
const MAX_CONCURRENT_IMAGE_STAMPS = 24;
const activeImageStamps = [];
// ★ 動画スタンプ音量均一化
let videoStampNormalize = false;
let videoStampNormalizeMode = 'realtime'; // 'realtime' | 'ffmpeg'
const stampLoudnessMap = {}; // 'stamps/xxx.mp4' → LUFS
const NORMALIZE_TARGET_RMS = 0.12;
const NORMALIZE_TARGET_LUFS = -16;
const NORMALIZE_MIN_GAIN = 0.15;
const NORMALIZE_MAX_GAIN = 6;
let normalizeAudioContext = null;

function getNormalizeAudioContext() {
  if (!normalizeAudioContext) {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    normalizeAudioContext = new AudioCtor();
  }
  if (normalizeAudioContext.state === 'suspended') {
    normalizeAudioContext.resume().catch(() => {});
  }
  return normalizeAudioContext;
}

function startLoudnessMeasurement(videoEntry, ctx, gainNode, analyser) {
  const samples = [];
  const buffer = new Float32Array(analyser.fftSize);
  const startTime = Date.now();
  const MEASURE_MS = 400;

  const tick = () => {
    if (videoEntry.audioStopped) return;
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
    const rms = Math.sqrt(sum / buffer.length);
    if (rms > 0.001) samples.push(rms);
    if (Date.now() - startTime < MEASURE_MS) {
      setTimeout(tick, 50);
      return;
    }
    if (videoEntry.audioStopped || !samples.length) return;
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)];
    if (!(median > 0.001)) return;
    let gain = NORMALIZE_TARGET_RMS / median;
    gain = Math.min(NORMALIZE_MAX_GAIN, Math.max(NORMALIZE_MIN_GAIN, gain));
    gain *= Math.max(0, videoStampVolume);
    gainNode.gain.setTargetAtTime(gain, ctx.currentTime, 0.08);
    console.log('[Overlay] 音量均一化適用:', Math.round(gain * 100) / 100, '倍 (RMS:', Math.round(median * 1000) / 1000, ')');
  };

  setTimeout(tick, 100);
}

function getLoudnessGain(src) {
  const key = (src || '').replace(/^\//, '');
  const lufs = stampLoudnessMap[key];
  if (typeof lufs !== 'number' || !Number.isFinite(lufs)) return null;
  let gain = Math.pow(10, (NORMALIZE_TARGET_LUFS - lufs) / 20);
  gain = Math.min(NORMALIZE_MAX_GAIN, Math.max(NORMALIZE_MIN_GAIN, gain));
  gain *= Math.max(0, videoStampVolume);
  return gain;
}

function setupVideoNormalization(video, videoEntry, src) {
  const ctx = getNormalizeAudioContext();
  if (!ctx) return false;
  try {
    const source = ctx.createMediaElementSource(video);
    const gainNode = ctx.createGain();
    gainNode.gain.value = 1;
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    videoEntry.audioNodes = { source, gainNode };

    // ffmpeg計測モード: 計測値からゲインを決定（未計測時はリアルタイム計測へフォールバック）
    if (videoStampNormalizeMode === 'ffmpeg') {
      const ffmpegGain = getLoudnessGain(src);
      if (ffmpegGain !== null) {
        gainNode.gain.value = ffmpegGain;
        console.log('[Overlay] 音量均一化適用(ffmpeg計測):', Math.round(ffmpegGain * 100) / 100, '倍');
        return true;
      }
    }

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser); // 測定用タップ（ゲイン前）
    videoEntry.audioNodes.analyser = analyser;
    startLoudnessMeasurement(videoEntry, ctx, gainNode, analyser);
    return true;
  } catch (error) {
    console.warn('[Overlay] 音量均一化の設定に失敗:', error);
    return false;
  }
}
// ★ 着信音設定
let stampSoundConfig = {
  selectedSound: 'sound1',
  volume: 0.5
};

let ohinerimakiSoundVolume = 0.5;
let currentOhinerimakiAudio = null;

const ohinerimakiListContainer = document.getElementById('ohinerimakiNotifications');
const vcastAvatar = document.getElementById('vcastAvatar');
const vcastAvatarImage = document.getElementById('vcastAvatarImage');
const vcastFace = new VcastExpression.View(vcastAvatarImage, message => console.warn('[Vcast]', message));
let vcastReadingActive=false, vcastMicActive=false, vcastReadingEvents=0;
function updateVcastMouth(){vcastFace.setSpeaking(VcastMotion.mouthActive(vcastConfig,vcastMicActive,vcastReadingActive));}
const overlayTextItem = document.getElementById('overlayTextItem');
const overlayTextBox = document.getElementById('overlayTextBox');
const overlayTextResizeHandle = document.getElementById('overlayTextResizeHandle');


let vcastConfig = null;
let vcastState = null;
let vcastMicStream = null;
let vcastMicAnalyzer = null;
let vcastMicAnimationId = null;
let vcastMicRequestId = 0;
let vcastMicRippleAt = 0;
let vcastMicDeviceId = null;

// ★ 着信音キャッシュ
const soundCache = {};

// ★ 現在再生中の音声を管理
let currentPlayingAudio = null;

function setOverlayTextVisibility(visible) {
  if (!overlayTextItem) return;
  overlayTextItem.classList.toggle('is-hidden', !visible);
  overlayTextItem.setAttribute('aria-hidden', visible ? 'false' : 'true');
}

function fitOverlayTextToContent() {
  if (!overlayTextBox || overlayTextBox.dataset.resized === 'true') return;
  overlayTextBox.style.width = 'auto';
  overlayTextBox.style.height = 'auto';
  const nextWidth = Math.min(overlayTextBox.scrollWidth + 2, window.innerWidth - 40);
  const nextHeight = Math.min(overlayTextBox.scrollHeight + 2, window.innerHeight - 40);
  overlayTextBox.style.width = `${Math.max(nextWidth, 120)}px`;
  overlayTextBox.style.height = `${Math.max(nextHeight, 52)}px`;
}

function applyOverlayTextStyles(state) {
  if (!overlayTextBox) return;
  if (overlayTextBox.textContent !== state.text) overlayTextBox.textContent = state.text;
  overlayTextBox.style.fontSize = `${state.textSize}px`;
  const width = state.stroke ? state.strokeWidth : 0;
  const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
  overlayTextBox.style.textShadow = width
    ? offsets.map(([x, y]) => `${x * width}px ${y * width}px 0 ${state.strokeColor}`).join(', ')
    : '0 1px 3px rgba(0, 0, 0, 0.4)';
  setOverlayTextVisibility(state.textVisible);
  if (state.textVisible) fitOverlayTextToContent();
}

/**
 * スタンプ着信音を再生
 */
function playStampSound(stampUrl) {
  if (!stampUrl) return;
  
  // mp4/webmは動画なので着信音を鳴らさない
  const ext = stampUrl.toLowerCase().split('.').pop().split('?')[0];
  if (ext === 'mp4' || ext === 'webm') {
    return;
  }
  
  // ランダム選択の場合
  let soundFile = stampSoundConfig.selectedSound;
  if (soundFile === 'random') {
    const sounds = ['sound1', 'sound2', 'sound3', 'sound4'];
    soundFile = sounds[Math.floor(Math.random() * sounds.length)];
  }
  
  const soundPath = `/sounds/${soundFile}.mp3`;
  // ★ 前回の再生を停止
  if (currentPlayingAudio) {
    currentPlayingAudio.pause();
    currentPlayingAudio.currentTime = 0;
  }

  // ★ キャッシュから取得または新規作成
  if (!soundCache[soundPath]) {
    soundCache[soundPath] = new Audio(soundPath);
  }

  const audio = soundCache[soundPath];
  audio.volume = stampSoundConfig.volume;

  // 再生
  currentPlayingAudio = audio;
  audio.play().catch(err => {
    console.log('[Overlay] 着信音再生失敗:', err.message);
    currentPlayingAudio = null;
  });
}

function playOhinerimakiSound() {
  const soundPath = '/sounds/ohinerimaki-bell.mp3';

  if (currentOhinerimakiAudio) {
    currentOhinerimakiAudio.pause();
    currentOhinerimakiAudio.currentTime = 0;
  }

  const audio = new Audio(soundPath);
  audio.volume = ohinerimakiSoundVolume;
  currentOhinerimakiAudio = audio;
  audio.play().catch(err => {
    console.log('[Overlay] おひねり音再生失敗:', err.message);
    currentOhinerimakiAudio = null;
  });
}

function formatOhinerimakiIcon(notification) {
  if (notification.icon === 'money') {
    return '💰';
  }
  return '🎁';
}

function formatOhinerimakiLabel(notification) {
  if (notification.icon === 'money') {
    const amountText = notification.amount ? `${notification.amount}円` : '';
    return `${amountText} ${notification.name || ''}`.trim();
  }
  return notification.name || '';
}

function renderOhinerimakiNotification(notification) {
  if (!ohinerimakiListContainer) return;

  const item = document.createElement('div');
  item.className = 'ohinerimaki-notification-item';
  item.dataset.id = notification.id;

  const icon = document.createElement('span');
  icon.className = 'ohinerimaki-notification-icon';
  icon.textContent = formatOhinerimakiIcon(notification);

  const name = document.createElement('span');
  name.className = 'ohinerimaki-notification-name';
  name.textContent = formatOhinerimakiLabel(notification);

  item.appendChild(icon);
  item.appendChild(name);
  ohinerimakiListContainer.appendChild(item);
  ohinerimakiListContainer.scrollTop = ohinerimakiListContainer.scrollHeight;
}

function removeOhinerimakiNotification(id) {
  if (!ohinerimakiListContainer) return;
  const target = ohinerimakiListContainer.querySelector(`[data-id="${id}"]`);
  if (target) {
    target.remove();
  }
}

async function loadOhinerimakiInitialState() {
  if (!ohinerimakiListContainer) return;
  try {
    const [configRes, notificationsRes] = await Promise.all([
      fetch('/api/ohinerimaki-config'),
      fetch('/api/ohinerimaki-notifications')
    ]);

    if (configRes.ok) {
      const configData = await configRes.json();
      if (configData?.config?.soundVolume !== undefined) {
        ohinerimakiSoundVolume = configData.config.soundVolume / 100;
      }
    }

    if (notificationsRes.ok) {
      const notificationData = await notificationsRes.json();
      const notifications = Array.isArray(notificationData.notifications)
        ? notificationData.notifications
        : [];
      ohinerimakiListContainer.innerHTML = '';
      notifications.forEach(renderOhinerimakiNotification);
    }
  } catch (error) {
    console.warn('[Overlay] おひねり通知初期化失敗:', error);
  }
}

function handleOhinerimakiBell(notification) {
  if (!notification) return;
  playOhinerimakiSound();
  showStampOnOverlay({ filename: '/images/ohinerimaki-present.gif' }, { playSound: false });

  setTimeout(() => {
    renderOhinerimakiNotification(notification);
  }, stampDuration);
}

function updateVcastConfig(config) {
  if (!config || !vcastAvatar || !vcastAvatarImage) return;
  vcastConfig = config;

  Promise.resolve(vcastFace.configure(config)).then(updateVcastMouth);
  vcastAvatar.style.display = config.enabled && config.avatarImage ? 'flex' : 'none';
  vcastAvatar.style.width = `${config.size || 150}px`;
  vcastAvatar.style.height = `${config.size || 150}px`;

  vcastAvatar.classList.remove(
    'position-bottom-left',
    'position-bottom-center',
    'position-bottom-right',
    'idle-bounce',
    'idle-shake',
    'idle-rotate',
    'idle-breathe',
    'idle-tilt',
    'idle-rotate',
    'idle-heartbeat',
    'idle-stomp',
    'idle-micro-rotate',
    ...VcastMotion.idle.map(name => `idle-${name}`)
  );

  const positionClass = `position-${config.position || 'bottom-right'}`;
  vcastAvatar.classList.add(positionClass);

  const idleAnimation = config.idleAnimation || config.animation;
  const animationClass = VcastMotion.idle.includes(idleAnimation) ? `idle-${idleAnimation}` : null;
  if (animationClass) {
    vcastAvatar.classList.add(animationClass);
  }

  vcastAvatar.style.setProperty('--vcast-idle-speed', config.animationSpeed || 1);
  vcastAvatar.style.setProperty(
    '--vcast-idle-intensity',
    ((config.idleIntensity ?? 100) / 100) * 5
  );

  if (VcastMotion.enabled(config)) {
    if (vcastMicDeviceId !== (config.micDeviceId || null)) {
      stopVcastMic();
    }
    vcastMicDeviceId = config.micDeviceId || null;
    startVcastMic();
  } else {
    stopVcastMic();
    vcastAvatar.classList.remove('mic-bright', 'mic-dim', 'mic-pulse', 'mic-glow');
    vcastAvatar.classList.remove('mic-glow');
    vcastAvatar.style.filter = '';
    vcastMicActive=false; updateVcastMouth();
    if (vcastAvatarImage) {
      vcastAvatarImage.style.transform = '';
      vcastAvatarImage.style.filter = '';
    }
  }
  window.dispatchEvent(new Event('vcastConfigRendered'));
}

function updateVcastState(state) {
  if (!state) return;
  vcastState = {
    ...(vcastState || {}),
    ...state
  };
}

function showVcastReaction(payload) {
  if (!vcastAvatar || !vcastConfig) return;
  if (!vcastConfig.enabled) return;

  const reaction = document.createElement('div');
  reaction.className = 'vcast-reaction';

  const icon = document.createElement('span');
  icon.textContent = reactionIcon(payload.action);
  reaction.appendChild(icon);

  const points = document.createElement('span');
  points.className = 'vcast-reaction-points';
  points.textContent = `+${payload.points}`;
  reaction.appendChild(points);

  const offsetX = Math.floor(Math.random() * 20) - 10;
  reaction.style.right = `${20 + offsetX}px`;

  vcastAvatar.appendChild(reaction);
  setTimeout(() => reaction.remove(), 1700);

  const ripple = document.createElement('div');
  ripple.className = 'vcast-ripple';
  ripple.style.bottom = '20px';
  ripple.style.right = '40px';
  vcastAvatar.appendChild(ripple);
  setTimeout(() => ripple.remove(), 1400);
}

function reactionIcon(action) {
  switch (action) {
    case 'stroke':
      return '🫳';
    case 'massage':
      return '🤲';
    case 'rub':
      return '🖐️';
    case 'lick':
      return '👅';
    default:
      return '✨';
  }
}

async function startVcastMic() {
  if (vcastMicStream || !navigator.mediaDevices?.getUserMedia) return;
  const requestId = ++vcastMicRequestId;
  try {
    const deviceId = vcastConfig?.micDeviceId;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        autoGainControl: false,
        echoCancellation: false,
        noiseSuppression: false
      }
    });
    if (
      requestId !== vcastMicRequestId ||
      !vcastConfig?.enabled ||
      !VcastMotion.enabled(vcastConfig)
    ) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    vcastMicStream = stream;
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioContext.createMediaStreamSource(vcastMicStream);
    const analyzer = audioContext.createAnalyser();
    analyzer.fftSize = 256;
    source.connect(analyzer);
    vcastMicAnalyzer = { analyzer, audioContext };
    loopVcastMic();
  } catch (error) {
    console.warn('[Vcast] マイク取得失敗:', error);
  }
}

function stopVcastMic() {
  vcastMicRequestId += 1;
  if (vcastMicStream) {
    vcastMicStream.getTracks().forEach(track => track.stop());
  }
  vcastMicStream = null;
  vcastMicActive=false; updateVcastMouth();
  if (vcastMicAnalyzer?.audioContext) {
    vcastMicAnalyzer.audioContext.close();
  }
  vcastMicAnalyzer = null;
  if (vcastMicAnimationId) {
    cancelAnimationFrame(vcastMicAnimationId);
    vcastMicAnimationId = null;
  }
}

function loopVcastMic() {
  if (!vcastMicAnalyzer || !vcastAvatar) return;
  const { analyzer } = vcastMicAnalyzer;
  const data = new Uint8Array(analyzer.frequencyBinCount);
  analyzer.getByteFrequencyData(data);
  const avg = data.reduce((sum, v) => sum + v, 0) / data.length;
  const level = VcastMotion.level(avg, vcastConfig);
  const intensity = ((vcastConfig?.micIntensity ?? 100) / 100) * 5;
  const active = level.active;
  vcastMicActive=active; updateVcastMouth();
  const volume = level.value;
  const micAnimation = vcastConfig?.micAnimation || 'none';

  if (vcastAvatarImage) {
    vcastAvatarImage.style.transform = '';
    vcastAvatarImage.style.filter = '';
  }
  vcastAvatar.classList.toggle('mic-glow', false);
  vcastAvatar.classList.toggle('mic-bright', false);
  vcastAvatar.classList.toggle('mic-dim', false);
  vcastAvatar.classList.toggle('mic-pulse', false);
  vcastAvatar.style.filter = '';

  if (micAnimation === 'bright') {
    if (vcastAvatarImage && active) {
      const brightness = 1 + 0.25 * intensity;
      vcastAvatarImage.style.filter = `brightness(${brightness})`;
    }
  } else if (micAnimation === 'scale') {

    if (vcastAvatarImage && active) {
      const scale = 1 + Math.min(0.12 * intensity, volume / 400);
      vcastAvatarImage.style.transform = `scale(${scale})`;
    }
  } else if (micAnimation === 'bounce') {
    if (vcastAvatarImage && active) {
      const offset = Math.min(24 * intensity, volume / 6);
      vcastAvatarImage.style.transform = `translateY(-${offset}px)`;
    }
  } else if (micAnimation === 'nod') {
    if (vcastAvatarImage && active) {
      const angle = -Math.min(18 * intensity, volume / 5);
      vcastAvatarImage.style.transform = `rotate(${angle}deg)`;
    }
  } else if (micAnimation === 'glow') {
    if (active) {
      const glowSize = 8 * intensity;
      vcastAvatar.style.filter = `drop-shadow(0 0 ${glowSize}px rgba(255, 255, 255, 0.6))`;
    }
  } else if (micAnimation === 'ripple') {
    const now = Date.now();
    if (active && now - vcastMicRippleAt > 900) {
      vcastMicRippleAt = now;
    const ripple = document.createElement('div');
    ripple.className = 'vcast-ripple';
    ripple.style.setProperty('--vcast-ripple-scale', String(1 + intensity * 0.6));
    ripple.style.bottom = '20px';
    ripple.style.right = '40px';
      vcastAvatar.appendChild(ripple);
      setTimeout(() => ripple.remove(), 1400);
    }
  }

  if (active && vcastAvatarImage) {
    const transform = VcastMotion.transform(micAnimation, volume, intensity / 5, performance.now());
    if (transform) vcastAvatarImage.style.transform = transform;
  }

  vcastMicAnimationId = requestAnimationFrame(loopVcastMic);
}


// 起動直後から必ずセットアップモード(枠＋ハンドル有効)にしておく
const indicatorControls = window.electronAPI?.indicator;
if (indicatorControls) {
  let receivedSettings = false;
  function applyIndicatorControls(state) {
    setupMode = state.setup;
    document.body.classList.toggle('setup-mode', setupMode);
    document.body.classList.toggle('drawing-mode', state.drawing === true);
    applyOverlayTextStyles(state);
  }
  indicatorControls.onChanged(state => {
    receivedSettings = true;
    applyIndicatorControls(state);
  });
  indicatorControls.getState().then(state => {
    if (!receivedSettings) applyIndicatorControls(state);
  }).catch(console.error);
}

const overlayTextDragHandle = document.getElementById('overlayTextDragHandle');
if (overlayTextItem && overlayTextDragHandle) {
  let drag = null;
  function moveText(left, top) {
    const x = Math.max(0, Math.min(left, window.innerWidth - overlayTextItem.offsetWidth));
    const y = Math.max(0, Math.min(top, window.innerHeight - overlayTextItem.offsetHeight));
    overlayTextItem.style.left = `${x}px`;
    overlayTextItem.style.top = `${y}px`;
    overlayTextItem.style.transform = 'none';
  }
  overlayTextDragHandle.addEventListener('pointerdown', event => {
    if (!setupMode || event.button !== 0 || drag) return;
    const rect = overlayTextItem.getBoundingClientRect();
    drag = { pointer:event.pointerId, offsetX:event.clientX-rect.left, offsetY:event.clientY-rect.top };
    overlayTextItem.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  overlayTextItem.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId) return;
    if (!setupMode) { stopDrag(event); return; }
    moveText(event.clientX - drag.offsetX, event.clientY - drag.offsetY);
  });
  function stopDrag(event) {
    if (!drag || (event && drag.pointer !== event.pointerId)) return;
    const pointer = drag.pointer;
    drag = null;
    if (overlayTextItem.hasPointerCapture(pointer)) overlayTextItem.releasePointerCapture(pointer);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    overlayTextItem.addEventListener(type, stopDrag);
  }
  new ResizeObserver(() => {
    if (!overlayTextItem.checkVisibility()) stopDrag();
  }).observe(overlayTextItem);
  window.addEventListener('resize', () => {
    if (!overlayTextItem.style.left || !overlayTextItem.checkVisibility()) return;
    const rect = overlayTextItem.getBoundingClientRect();
    moveText(rect.left, rect.top);
  });
  window.addEventListener('blur', () => stopDrag());
  overlayTextDragHandle.addEventListener('keydown', event => {
    const direction = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (!setupMode || !direction || drag) return;
    event.preventDefault();
    const rect = overlayTextItem.getBoundingClientRect(), step = event.shiftKey ? 25 : 8;
    moveText(rect.left + direction[0] * step, rect.top + direction[1] * step);
  });
}

if (overlayTextResizeHandle && overlayTextBox) {
  let isResizing = false;
  let startX = 0;
  let startY = 0;
  let startWidth = 0;
  let startHeight = 0;

  const onResizeMove = (event) => {
    if (!isResizing) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const nextWidth = Math.max(startWidth + dx, 120);
    const nextHeight = Math.max(startHeight + dy, 52);
    overlayTextBox.style.width = `${nextWidth}px`;
    overlayTextBox.style.height = `${nextHeight}px`;
  };

  const onResizeEnd = () => {
    if (!isResizing) return;
    isResizing = false;
    document.removeEventListener('pointermove', onResizeMove);
    document.removeEventListener('pointerup', onResizeEnd);
  };

  overlayTextResizeHandle.addEventListener('pointerdown', (event) => {
    if (!setupMode) return;
    event.preventDefault();
    const rect = overlayTextBox.getBoundingClientRect();
    overlayTextBox.dataset.resized = 'true';
    isResizing = true;
    startX = event.clientX;
    startY = event.clientY;
    startWidth = rect.width;
    startHeight = rect.height;
    document.addEventListener('pointermove', onResizeMove);
    document.addEventListener('pointerup', onResizeEnd);
  });
}

// 左下のリサイズハンドル
const resizeHandle = document.getElementById('resizeHandle');

if (!resizeHandle) {
  console.warn('[Overlay] resizeHandle not found');
} else {
  let isResizing = false;

  // 現在のオーバーレイの幅と高さ(初期値はウインドウサイズを読む)
  let currentWidth = window.innerWidth || 600;
  let currentHeight = window.innerHeight || 400;

  let startX = 0;
  let startY = 0;
  let startWidth = currentWidth;
  let startHeight = currentHeight;

  let rafId = null;

  // メインプロセスへサイズ変更を通知
  function sendResize(width, height) {
    if (!window.electronAPI || typeof window.electronAPI.resizeOverlay !== 'function') {
      console.warn('[Overlay] electronAPI.resizeOverlay is not available');
      return;
    }
    window.electronAPI.resizeOverlay(Math.round(width), Math.round(height));
  }

  function onMouseDown(e) {
    if (!setupMode) {
      // 透過モード中はリサイズ禁止
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    isResizing = true;

    startX = e.screenX;
    startY = e.screenY;
    startWidth = currentWidth;
    startHeight = currentHeight;

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  function onMouseMove(e) {
    if (!isResizing) return;

    const dx = e.screenX - startX;
    const dy = e.screenY - startY;

    // 左下ハンドル想定:
    // 左にドラッグ → 幅を広げる
    // 下にドラッグ → 高さを広げる
    let newWidth = startWidth - dx;
    let newHeight = startHeight + dy;

    // 最小サイズ制限
    if (newWidth < 200) newWidth = 200;
    if (newHeight < 120) newHeight = 120;

    currentWidth = newWidth;
    currentHeight = newHeight;

    // resize を投げすぎないように requestAnimationFrame で間引く
    if (rafId) return;

    rafId = requestAnimationFrame(() => {
      rafId = null;
      sendResize(currentWidth, currentHeight);
    });
  }

  function onMouseUp() {
    if (!isResizing) return;

    isResizing = false;

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', onMouseUp);
  }

  resizeHandle.addEventListener('mousedown', onMouseDown);
}

// ===== スタンプ表示処理 =====

function showStampOnOverlay(payload, options = {}) {
  if (!payload || !payload.filename) return;

  let src = payload.filename;

  // ★ P0セキュリティ: 外部の絶対URLは読み込まない。
  // 相対パス（/stamps/・/images/・stamps/）のみ許可し、
  // リスナー送信による任意URL描画（IP・時刻の外部リーク）を防ぐ。
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
    console.warn('[Overlay] 外部URLスタンプを拒否:', src);
    return;
  }

  // ★ 修正:パス処理を改善
  //（着信音は画像スタンプのロード成功後＝表示と同時に鳴らす。
  //　従来はここで再生していたため、読込失敗やパストラバーサリー拒否時に
  //　「音だけ鳴って映像が出ない」状態になっていた → showStampOnOverlay内の
  //　img load ハンドラへ移動済み）
  if (src.startsWith('/')) {
    // 1. "/" から始まる場合は、先頭の "/" を削除
    src = src.substring(1);
  } else if (!src.startsWith(`${STAMP_DIR}/`)) {
    // 2. "stamps/" で始まっていない場合は追加
    src = `${STAMP_DIR}/${src}`;
  }
  // 3. パストラバーサリー（../）を含むパスは拒否
  if (src.includes('..')) {
    console.warn('[Overlay] 不正なパスのスタンプを拒否:', src);
    return;
  }

  console.log('[Overlay] Stamp path:', src);

  // ★ 動画判定
  const lowerSrc = src.toLowerCase();
  const isVideo = lowerSrc.endsWith('.mp4') || lowerSrc.endsWith('.webm');

  if (isVideo) {
    // ===== 動画スタンプの処理 =====
    // ★ 連打防止ON: 再生中の動画があるときの挙動
    if (videoStampAntiSpam && activeVideoEntries.size > 0) {
      if (videoStampAntiSpamMode === 'replace') {
        // 再生中の動画を停止して新しい動画に切り替え
        for (const entry of [...activeVideoEntries]) entry.stop();
      } else {
        console.log('[Overlay] 連打防止: 再生中のため動画スタンプを無視:', src);
        return;
      }
    }

    const video = document.createElement('video');
    video.className = 'stamp-instance';
    video.src = src;
    video.autoplay = true;
    video.muted = videoStampMuted;
    video.volume = videoStampMuted ? 0 : videoStampVolume;
    video.loop = false;
    video.playsInline = true;
    video.setAttribute('playsinline', 'playsinline');

    video.addEventListener('loadedmetadata', () => {
      const overlayWidth =
        window.innerWidth ||
        document.documentElement.clientWidth ||
        800;
      const overlayHeight =
        window.innerHeight ||
        document.documentElement.clientHeight ||
        600;

      const videoWidth = video.videoWidth || 320;
      const videoHeight = video.videoHeight || 240;

      // ★ スライダーで指定された倍率を使う
      const baseScale = stampBaseSize / Math.max(videoWidth, videoHeight, 1);
      let scale = baseScale * currentStampScale;
      scale = Math.min(scale, overlayWidth / videoWidth, overlayHeight / videoHeight);

      const finalWidth  = videoWidth  * scale;
      const finalHeight = videoHeight * scale;

      video.style.width = `${finalWidth}px`;
      video.style.height = `${finalHeight}px`;
      video.style.objectFit = 'contain';
      video.style.transform = 'none';

      const maxX = Math.max(overlayWidth  - finalWidth, 0);
      const maxY = Math.max(overlayHeight - finalHeight, 0);

      video.style.left = `${Math.random() * maxX}px`;
      video.style.top  = `${Math.random() * maxY}px`;

      // 再生開始
      video.play().catch(err => {
        console.error('[Overlay] Failed to play video:', err);
      });
    });

       // ★ 動画が終わったら即座に消す
     let videoRemoved = false;
     const videoEntry = {
       stop: () => {
         if (videoRemoved) return;
         videoRemoved = true;
         activeVideoEntries.delete(videoEntry);
         videoEntry.audioStopped = true;
         if (videoEntry.audioNodes) {
           try {
             videoEntry.audioNodes.source.disconnect();
             videoEntry.audioNodes.gainNode.disconnect();
             videoEntry.audioNodes.analyser.disconnect();
           } catch (e) {}
         }
         video.pause();
         video.remove();
       }
     };
     activeVideoEntries.add(videoEntry);
     const removeVideo = videoEntry.stop;

     // ★ 音量均一化: Web Audio グラフ経由で再生
     if (videoStampNormalize && !videoStampMuted) {
       video.volume = 1;
       if (!setupVideoNormalization(video, videoEntry, src)) {
         video.volume = videoStampVolume; // 失敗時は通常再生へ
       }
     }

     video.addEventListener('ended', () => {
       video.classList.add('fade-out');
       setTimeout(removeVideo, 400); // フェードアウト時間
     });

     video.addEventListener('error', () => {
       console.error('[Overlay] Failed to load video:', src);
       video.classList.add('fade-out');
       setTimeout(removeVideo, 400);
     });

     document.body.appendChild(video);

     // ★ P1: 設定された時間で消す（メタデータ読込完了＝表示開始から計測。
     // 読込に時間がかかるスタンプで「見えたそばから消える」のを防ぐ）
     // ★ P2-J: 「最後まで再生」ON のときは動画長に合わせて消す（安全上限 60秒+表示時間。
     // duration が読めないファイルは従来通り表示時間で消える）
     video.addEventListener('loadedmetadata', () => {
     let totalMs = stampDuration;
     if (videoStampPlayToEnd) {
       const durMs = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : 0;
       totalMs = durMs > 0 ? Math.min(durMs + 400, 60000 + stampDuration) : stampDuration;
     }
     const fadeOutTime = Math.max(totalMs - 400, 100);
     setTimeout(() => {
       video.classList.add('fade-out');
     }, fadeOutTime);

     setTimeout(removeVideo, totalMs);
     }, { once: true });

  } else {
    // ===== 画像スタンプの処理(既存のまま) =====
    const img = document.createElement('img');
    img.className = 'stamp-instance';
    // お絵かき専用の受信処理で作ったキャンバスだけを画像化する。
    img.src = options.drawingCanvas instanceof HTMLCanvasElement ? options.drawingCanvas.toDataURL('image/png') : src;
    if(options.drawingCanvas instanceof HTMLCanvasElement)img.dataset.drawing='true';

    // ★ P2-I: 同時表示制御用エントリー（削除時は一覧から外して DOM からも消す）
    const imageEntry = { el: img };
    const removeImage = () => {
      const index = activeImageStamps.indexOf(imageEntry);
      if (index !== -1) activeImageStamps.splice(index, 1);
      img.remove();
    };
    imageEntry.remove = removeImage;
    
img.addEventListener('load', () => {
      const overlayWidth =
        window.innerWidth ||
        document.documentElement.clientWidth ||
        800;
      const overlayHeight =
        window.innerHeight ||
        document.documentElement.clientHeight ||
        600;

      const naturalWidth = img.naturalWidth || 100;
      const naturalHeight = img.naturalHeight || 100;

      // ★ スライダーで指定された倍率を使う
      const baseScale = stampBaseSize / Math.max(naturalWidth, naturalHeight, 1);
      let scale = baseScale * currentStampScale;
      scale = Math.min(scale, overlayWidth / naturalWidth, overlayHeight / naturalHeight);

      const finalWidth  = naturalWidth  * scale;
      const finalHeight = naturalHeight * scale;

      img.style.width = `${finalWidth}px`;
      img.style.height = `${finalHeight}px`;
      img.style.objectFit = 'contain';
      img.style.transform = 'none';

      const maxX = Math.max(overlayWidth  - finalWidth, 0);
      const maxY = Math.max(overlayHeight - finalHeight, 0);

      img.style.left = `${Math.random() * maxX}px`;
      img.style.top  = `${Math.random() * maxY}px`;
      
      // ★ ロード完了後にDOMに追加
      document.body.appendChild(img);

      // ★ 着信音は表示と同時（ロード成功後）に鳴らす
      if (options.playSound !== false) {
        playStampSound(src);
      }

      // ★ P2-I: 同時表示に登録。上限超過は最も古い画像から消す（自分自身が
      // 即座に追い出されないよう、自分の分は除外して判定する）
      activeImageStamps.push(imageEntry);
      while (activeImageStamps.length > MAX_CONCURRENT_IMAGE_STAMPS) {
        const oldest = activeImageStamps.find((entry) => entry !== imageEntry);
        if (!oldest) break;
        oldest.remove();
      }
    });

    img.addEventListener('error', () => {
      console.error('[Overlay] Failed to load stamp image:', src);
    });

  


    // ★ P1: ロード完了後にフェードアウトを scheduled
    // （従来は表示前からタイマー開始しており、読込が遅いスタンプは
    // 表示された直後に消えていた）
    img.addEventListener('load', () => {
      // ★ P1: 設定された時間で消す
      const fadeOutTime = stampDuration - 400; // 0.4秒前にフェードアウト開始
      setTimeout(() => {
        img.classList.add('fade-out');
      }, fadeOutTime);

      setTimeout(() => {
        removeImage(); // ★ P2-I: 一覧からも解除
      }, stampDuration);
    }, { once: true });

    img.addEventListener('error', () => {
      console.error('[Overlay] Failed to load stamp image:', src);
      removeImage(); // ★ P2-I: 一覧からも解除
    });
  }
}

// ★ スタンプサイズ変更通知
if (window.electronAPI && typeof window.electronAPI.onStampScale === 'function') {
  window.electronAPI.onStampScale((payload) => {
    if (!payload || typeof payload.scale !== 'number') return;
    currentStampScale = payload.scale;
    console.log('[Overlay] Stamp scale updated:', currentStampScale);
  });
} else {
  console.warn('[Overlay] electronAPI.onStampScale が利用できません');
}

// ★ スタンプ本体受信 → 表示
if (window.electronAPI && typeof window.electronAPI.onStamp === 'function') {
  window.electronAPI.onStamp((payload) => {
    console.log('[Overlay] Stamp received:', payload);
    showStampOnOverlay(payload);
  });
} else {
  console.warn('[Overlay] electronAPI.onStamp が利用できません');
}

// ★ 動画スタンプ連打防止設定受信
if (window.electronAPI && typeof window.electronAPI.onVideoAntiSpam === 'function') {
  window.electronAPI.onVideoAntiSpam((payload) => {
    if (!payload) return;
    videoStampAntiSpam = !!payload.enabled;
    if (payload.mode === 'replace' || payload.mode === 'ignore') {
      videoStampAntiSpamMode = payload.mode;
    }
    console.log('[Overlay] Video anti-spam updated:', videoStampAntiSpam, videoStampAntiSpamMode);
  });
}

// ★ 音量均一化設定受信
if (window.electronAPI && typeof window.electronAPI.onVideoNormalize === 'function') {
  window.electronAPI.onVideoNormalize((payload) => {
    if (!payload) return;
    videoStampNormalize = !!payload.enabled;
    if (payload.mode === 'ffmpeg' || payload.mode === 'realtime') {
      videoStampNormalizeMode = payload.mode;
    }
    console.log('[Overlay] Video normalize updated:', videoStampNormalize, videoStampNormalizeMode);
  });
}

// ★ ラウドネスマップ受信（ffmpeg計測モード用）
if (window.electronAPI && typeof window.electronAPI.onStampLoudness === 'function') {
  window.electronAPI.onStampLoudness((payload) => {
    const loudness = payload?.loudness;
    if (!loudness) return;
    Object.keys(loudness).forEach((key) => {
      const lufs = Number(loudness[key]);
      if (Number.isFinite(lufs)) stampLoudnessMap[key] = lufs;
    });
    console.log('[Overlay] Loudness map updated:', Object.keys(loudness).length, '件');
  });
}

console.log('[Overlay] initialized, electronAPI:', !!window.electronAPI);

loadOhinerimakiInitialState();
let receivedVcastConfig = false;
fetch('/api/vcast-config')
  .then(res => res.json())
  .then(data => { if (!receivedVcastConfig) updateVcastConfig(data?.config); })
  .catch(() => {});
fetch('/api/vcast-state')
  .then(res => res.json())
  .then(data => updateVcastState(data?.state))
  .catch(() => {});

// ★ 音量設定受信
if (window.electronAPI && typeof window.electronAPI.onVideoVolume === 'function') {
  window.electronAPI.onVideoVolume((payload) => {
    if (!payload) return;
    if (typeof payload.volume === 'number') {
      videoStampVolume = payload.volume / 100; // 0-100 → 0.0-1.0
    }
    if (typeof payload.muted === 'boolean') {
      videoStampMuted = payload.muted;
    }
    console.log('[Overlay] Video volume updated:', videoStampVolume, 'muted:', videoStampMuted);
  });
} else {
  console.warn('[Overlay] electronAPI.onVideoVolume が利用できません');
}


// ★ 表示時間設定受信
if (window.electronAPI && typeof window.electronAPI.onStampDuration === 'function') {
  window.electronAPI.onStampDuration((payload) => {
    if (!payload || typeof payload.duration !== 'number') return;
    stampDuration = payload.duration * 1000; // 秒 → ミリ秒
    if (typeof payload.baseSize === 'number') {
      stampBaseSize = Math.max(120, Math.min(480, payload.baseSize));
    }
    // ★ P2-J: 最後まで再生フラグ（旧送信元は send しないので undefined のまま従来動作）
    if (typeof payload.playToEnd === 'boolean') {
      videoStampPlayToEnd = payload.playToEnd;
    }
    console.log('[Overlay] Stamp duration updated:', stampDuration, 'ms', 'baseSize:', stampBaseSize, 'playToEnd:', videoStampPlayToEnd);
  });
} else {
  console.warn('[Overlay] electronAPI.onStampDuration が利用できません');
}

// ★ 着信音設定受信
if (window.electronAPI && typeof window.electronAPI.onStampSound === 'function') {
  window.electronAPI.onStampSound((payload) => {
    if (!payload) return;
    if (payload.sound) {
      stampSoundConfig.selectedSound = payload.sound;
    }
    if (typeof payload.volume === 'number') {
      stampSoundConfig.volume = payload.volume / 100; // 0-100 → 0.0-1.0
    }
    console.log('[Overlay] Stamp sound updated:', stampSoundConfig);
  });
} else {
  console.warn('[Overlay] electronAPI.onStampSound が利用できません');
}

if (window.electronAPI && typeof window.electronAPI.onOhinerimakiBell === 'function') {
  window.electronAPI.onOhinerimakiBell((payload) => {
    console.log('[Overlay] Ohinerimaki bell received:', payload);
    handleOhinerimakiBell(payload);
  });
} else {
  console.warn('[Overlay] electronAPI.onOhinerimakiBell が利用できません');
}

if (window.electronAPI && typeof window.electronAPI.onOhinerimakiDeleted === 'function') {
  window.electronAPI.onOhinerimakiDeleted((payload) => {
    if (!payload?.id) return;
    removeOhinerimakiNotification(payload.id);
  });
} else {
  console.warn('[Overlay] electronAPI.onOhinerimakiDeleted が利用できません');
}

if (window.electronAPI && typeof window.electronAPI.onOhinerimakiVolume === 'function') {
  window.electronAPI.onOhinerimakiVolume((payload) => {
    if (!payload) return;
    if (typeof payload.volume === 'number') {
      ohinerimakiSoundVolume = payload.volume / 100;
    }
  });
} else {
  console.warn('[Overlay] electronAPI.onOhinerimakiVolume が利用できません');
}

if (window.electronAPI && typeof window.electronAPI.onVcastConfig === 'function') {
  window.electronAPI.onVcastConfig((payload) => {
    receivedVcastConfig = true;
    updateVcastConfig(payload);
  });
} else {
  console.warn('[Overlay] electronAPI.onVcastConfig が利用できません');
}

if (window.electronAPI && typeof window.electronAPI.onVcastReaction === 'function') {
  window.electronAPI.onVcastReaction((payload) => {
    showVcastReaction(payload);
    updateVcastState({ totalPoints: payload.totalPoints });
  });
} else {
  console.warn('[Overlay] electronAPI.onVcastReaction が利用できません');
}

if (window.electronAPI && typeof window.electronAPI.onVcastState === 'function') {
  window.electronAPI.onVcastState((payload) => {
    updateVcastState(payload);
  });
} else {
  console.warn('[Overlay] electronAPI.onVcastState が利用できません');
}

// ウィンドウの再作成時も、保存済み設定を読み込む。
fetch('/api/stamp-config').then(response => response.json()).then(({ config }) => {
  if (!config) return;
  stampSoundConfig.selectedSound = config.stampSound || 'sound1';
  stampSoundConfig.volume = (config.stampSoundVolume ?? 50) / 100;
  videoStampVolume = (config.videoVolume ?? 50) / 100;
  videoStampMuted = !!config.muteVideo;
  stampDuration = (config.stampDuration ?? 3) * 1000;
  stampBaseSize = config.stampBaseSize ?? 220;
  videoStampAntiSpam = !!config.videoStampAntiSpam;
  videoStampAntiSpamMode = config.videoStampAntiSpamMode === 'replace' ? 'replace' : 'ignore';
  videoStampNormalize = !!config.videoStampNormalize;
  videoStampNormalizeMode = config.videoStampNormalizeMode === 'ffmpeg' ? 'ffmpeg' : 'realtime';
  videoStampPlayToEnd = !!config.stampVideoPlayToEnd; // ★ P2-J
}).catch(error => console.error('スタンプ設定の読み込みに失敗しました', error));

// ラウドネスマップ初期読み込み（ffmpeg計測モード用）
fetch('/api/stamps/loudness').then(response => response.json()).then((data) => {
  const loudness = data?.loudness || {};
  Object.keys(loudness).forEach((key) => {
    const lufs = Number(loudness[key]);
    if (Number.isFinite(lufs)) stampLoudnessMap[key.replace(/^\//, '')] = lufs;
  });
  console.log('[Overlay] Loudness map loaded:', Object.keys(loudness).length, '件');
}).catch(error => console.error('ラウドネスマップの読み込みに失敗しました', error));


window.addEventListener('pagehide', () => { stopVcastMic(); vcastFace.stop(); });

// お絵かきスタンプは配信者側で作り直したPNG（512×512まで）。以前の版の線の記録も表示できる。
const offDrawingStamp=window.electronAPI?.onDrawingStamp?.(stamp=>{
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=512;
  if(typeof stamp?.png==='string'){
    const image=new Image();
    image.onload=()=>{canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;canvas.getContext('2d').drawImage(image,0,0);showStampOnOverlay({filename:'drawing.png'},{drawingCanvas:canvas});};
    image.src='data:image/png;base64,'+stamp.png;
    return;
  }
  if(!Array.isArray(stamp?.strokes) || stamp.strokes.length>512)return;
  DrawingBoard.paint(canvas,stamp.strokes);
  showStampOnOverlay({filename:'drawing.png'},{drawingCanvas:canvas});
});
window.addEventListener('pagehide',()=>offDrawingStamp?.());

const vcastReadingApi=window.electronAPI?.vcastReading;
const unsubscribeVcastReading=vcastReadingApi?.onChanged(state=>{vcastReadingEvents++;vcastReadingActive=!!state.active;updateVcastMouth();});
vcastReadingApi?.getState().then(state=>{if(vcastReadingEvents)return;vcastReadingActive=!!state.active;updateVcastMouth();}).catch(()=>{});
window.addEventListener('pagehide',()=>unsubscribeVcastReading?.());

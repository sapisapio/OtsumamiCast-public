// 音量の目盛りと反応判定を、設定画面とオーバーレイで共用する。
(function (root) {
  const idle = ['bounce', 'shake', 'rotate', 'breathe', 'tilt', 'micro-rotate', 'heartbeat', 'stomp', 'sway', 'pendulum', 'hop', 'jelly', 'orbit', 'doze'];
  const mic = ['bounce', 'nod', 'glow', 'ripple', 'bright', 'scale', 'squash', 'sway', 'tremble', 'jump', 'stretch', 'rock'];
  function enabled(config) { return !!config?.enabled && (mic.includes(config.micAnimation) || (!!config.mouth?.frames?.length && config.mouth.source !== 'reading')); }
  function mouthActive(config, micActive, readingActive) { return config?.mouth?.source === 'reading' ? readingActive : micActive; }
  function level(average, config) {
    const gain = Math.pow(2, ((config.voiceSensitivity ?? 50) - 50) / 25);
    const value = Math.max(0, Math.min(255, average * gain));
    const threshold = config.voiceThreshold ?? 50;
    return { value, percent: value / 255 * 100, thresholdPercent: threshold / 255 * 100, active: value > threshold };
  }
  function transform(kind, value, intensity, time) {
    const power = Math.min(1, value / 160) * intensity;
    const wave = Math.sin(time / 110);
    switch (kind) {
      case 'squash': return `scale(${1 + .18 * power}, ${1 - .15 * power})`;
      case 'sway': return `translateX(${wave * 14 * power}px)`;
      case 'tremble': return `translate(${Math.sin(time / 25) * 4 * power}px, ${Math.cos(time / 31) * 3 * power}px)`;
      case 'jump': return `translateY(${-Math.abs(wave) * 30 * power}px) rotate(${wave * 5 * power}deg)`;
      case 'stretch': return `scale(${1 - .08 * power}, ${1 + .25 * power})`;
      case 'rock': return `rotate(${wave * 12 * power}deg)`;
      default: return '';
    }
  }
  const api = { idle, mic, enabled, mouthActive, level, transform };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VcastMotion = api;
})(globalThis);

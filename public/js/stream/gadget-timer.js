// タイマーの時間の計算（カウントダウン・ストップウォッチ・ポモドーロ・アラーム）
// 状態はただのオブジェクトなので、メイン画面からタイマーの窓へそのまま送れる。
// 時間はメイン画面が数える。タイマーの窓を閉じたら終わりとみなして、止めて最初に戻す。

export const MODES = [['countdown', 'カウントダウン'], ['countup', 'カウントアップ'], ['pomodoro', 'ポモドーロ'], ['alarm', 'アラーム']];
const POMODOROS_PER_SET = 4; // 4回目の集中のあとは長い休憩
const MINUTE = 60000;

export function createTimer(options = {}) {
  return {
    mode: 'countdown',
    countdownMin: 15,
    focusMin: 25,
    breakMin: 5,
    longBreakMin: 15,
    alarmAt: '22:00',
    ...options,
    startedAt: null,
    banked: 0,
    onBreak: false,
    focusDone: 0,
    finishedAt: null,
    alarmTarget: null
  };
}

function elapsed(t, now) {
  return t.banked + (t.startedAt !== null ? now - t.startedAt : 0);
}

function nextAlarm(t, now) {
  const [h, m] = String(t.alarmAt).split(':').map(Number);
  const target = new Date(now);
  target.setHours(h || 0, m || 0, 0, 0);
  if (target.getTime() <= now) target.setDate(target.getDate() + 1);
  return target.getTime();
}

function isLongBreak(t) {
  return t.onBreak && t.focusDone > 0 && t.focusDone % POMODOROS_PER_SET === 0;
}

function phaseLength(t) {
  if (!t.onBreak) return t.focusMin * MINUTE;
  return (isLongBreak(t) ? t.longBreakMin : t.breakMin) * MINUTE;
}

export function reset(t) {
  t.startedAt = null;
  t.banked = 0;
  t.onBreak = false;
  t.focusDone = 0;
  t.finishedAt = null;
  t.alarmTarget = null;
}

export function start(t, now) {
  if (t.startedAt !== null) return;
  if (t.finishedAt !== null) reset(t);
  if (t.mode === 'alarm') t.alarmTarget = nextAlarm(t, now);
  t.startedAt = now;
}

export function pause(t, now) {
  if (t.startedAt === null) return;
  t.banked = elapsed(t, now);
  t.startedAt = null;
}

export function toggle(t, now) {
  if (t.startedAt !== null) pause(t, now);
  else start(t, now);
}

/**
 * 今の表示。進めるべきもの（ポモドーロの切り替え・時間切れ）は t に反映する
 * @returns {{label: string, ms: number, running: boolean, finished: boolean, idle: boolean, alert: ''|'chime'|'alarm'}}
 */
export function read(t, now) {
  const running = t.startedAt !== null;
  switch (t.mode) {
    case 'countup':
      return { label: 'STOPWATCH', ms: elapsed(t, now), running, finished: false, idle: false, alert: '' };
    case 'pomodoro': {
      let alert = '';
      let phase = phaseLength(t);
      while (elapsed(t, now) >= phase && phase > 0) {
        t.banked -= phase;
        if (!t.onBreak) t.focusDone++;
        t.onBreak = !t.onBreak;
        phase = phaseLength(t);
        alert = 'chime';
      }
      const label = !t.onBreak ? `FOCUS ${(t.focusDone % POMODOROS_PER_SET) + 1}/${POMODOROS_PER_SET}` : isLongBreak(t) ? 'LONG BREAK' : 'BREAK';
      return { label, ms: phase - elapsed(t, now), running, finished: false, idle: false, alert };
    }
    case 'alarm': {
      const label = `ALARM ${t.alarmAt}`;
      if (!running && t.finishedAt === null) return { label, ms: 0, running, finished: false, idle: true, alert: '' };
      if (t.finishedAt !== null) return { label, ms: 0, running: false, finished: true, idle: false, alert: '' };
      const left = t.alarmTarget - now;
      if (left <= 0) {
        t.finishedAt = now;
        t.startedAt = null;
        return { label, ms: 0, running: false, finished: true, idle: false, alert: 'alarm' };
      }
      return { label, ms: left, running, finished: false, idle: false, alert: '' };
    }
    default: {
      const total = t.countdownMin * MINUTE;
      if (t.finishedAt !== null) return { label: 'COUNTDOWN', ms: 0, running: false, finished: true, idle: false, alert: '' };
      const left = total - elapsed(t, now);
      if (left <= 0 && running) {
        t.finishedAt = now;
        t.banked = total;
        t.startedAt = null;
        return { label: 'COUNTDOWN', ms: 0, running: false, finished: true, idle: false, alert: 'alarm' };
      }
      return { label: 'COUNTDOWN', ms: Math.max(0, left), running, finished: false, idle: false, alert: '' };
    }
  }
}

/** 残り（経過）時間を 12:34 か 1:02:03 の形にする */
export function formatMs(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

// 声を鳴らす部分。VOICEVOX / AivisSpeech と、Windows の声（Web Speech）を同じ形で扱う

import { speedScale, webSpeechRate } from './speech-text.js';

const WINDOWS_PREFIX = 'win:';

// 起動直後は一覧が空のことがある（voiceschanged の後でも空のことがある）ので、届くまで少し待つ
async function waitForWindowsVoices() {
  const synth = window.speechSynthesis;
  if (!synth) return [];
  for (let i = 0; i < 25; i++) {
    const voices = synth.getVoices();
    if (voices.length) return voices;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return synth.getVoices();
}

export class Speaker {
  /**
   * @param {object} api electronAPI.bbs
   * @param {(message: string) => void} onMessage 音声エンジンに失敗したときなどの知らせ
   */
  constructor(api, onMessage) {
    this.api = api;
    this.onMessage = onMessage;
    this.voices = [];
    this.windowsVoices = [];
    this.generation = 0;
    this.stopCurrent = null;
  }

  // 実際の再生中だけ通知する。中継側の期限が切れないよう定期的にも知らせる。
  setReadingActive(active) {
    clearInterval(this.readingHeartbeat);
    this.api.setReadingActive?.(active);
    this.readingHeartbeat = active ? setInterval(() => this.api.setReadingActive?.(true), 1000) : null;
  }

  /** 声の一覧を取り直す（VOICEVOX をあとから起動した場合も拾う） */
  async refreshVoices() {
    const windows = await waitForWindowsVoices();
    // 日本語の声を先に並べる
    this.windowsVoices = [...windows].sort((a, b) => (b.lang === 'ja-JP') - (a.lang === 'ja-JP'));
    let engine = [];
    try {
      engine = await this.api.engineVoices();
    } catch (error) {
      console.warn('[Speaker] 音声エンジンの一覧を取得できません', error);
    }
    this.voices = [
      ...engine.map((v) => ({ id: v.id, label: v.label, engine: v.engine, style: v.style })),
      ...this.windowsVoices.map((v) => ({ id: WINDOWS_PREFIX + v.name, label: `Windows:${v.name.replace(/^Microsoft /, '').replace(/ - .*$/, '')}`, windows: v }))
    ];
    return this.voices;
  }

  /** 保存された声。見つからなければ最初の日本語の Windows の声 */
  resolve(id) {
    return this.voices.find((v) => v.id === id) || this.voices.find((v) => v.windows) || null;
  }

  get speaking() {
    return this.stopCurrent !== null;
  }

  /** 読み上げを止める。speak() の Promise は解決される */
  cancel() {
    this.setReadingActive(false);
    this.generation++;
    const stop = this.stopCurrent;
    this.stopCurrent = null;
    stop?.();
  }

  /**
   * 読み上げる。読み終わる（または止められる）と解決する
   * @param {string} text
   * @param {{voice: string, volume: number, rate: number}} options
   * @param {(fraction: number) => void} [onProgress] 読んだ割合（0〜1。テロップを声に合わせて出す）
   * @returns {Promise<boolean>} 最後まで読んだら true
   */
  async speak(text, { voice, volume, rate }, onProgress = () => {}) {
    this.cancel();
    const generation = this.generation;
    const chosen = this.resolve(voice);
    if (!chosen) {
      this.onMessage('読み上げに使える声がありません');
      return false;
    }
    if (chosen.engine) {
      try {
        const wav = await this.api.synthesize({ engine: chosen.engine, style: chosen.style, text, speed: speedScale(rate) });
        if (generation !== this.generation) return false;
        return await this.playWav(wav, volume, generation, onProgress);
      } catch (error) {
        if (generation !== this.generation) return false;
        this.onMessage(`音声エンジンに接続できません。Windows の声で読み上げます（${String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}）`);
        const fallback = this.voices.find((v) => v.windows);
        if (!fallback) return false;
        return this.speakWindows(text, fallback.windows, volume, rate, generation, onProgress);
      }
    }
    return this.speakWindows(text, chosen.windows, volume, rate, generation, onProgress);
  }

  playWav(wav, volume, generation, onProgress) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      const audio = new Audio(url);
      audio.volume = Math.max(0, Math.min(1, volume / 100));
      let watchdog = setTimeout(() => finish(true), 15000);
      let settled = false;
      const finish = (completed) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        audio.pause();
        audio.removeAttribute('src');
        URL.revokeObjectURL(url);
        if (generation === this.generation) {
          this.stopCurrent = null;
          this.setReadingActive(false);
        }
        if (completed) onProgress(1);
        resolve(completed);
      };
      const notify = active => { if (!settled && generation === this.generation) this.setReadingActive(active && volume > 0); };
      audio.addEventListener('playing', () => notify(true));
      audio.addEventListener('pause', () => notify(false));
      audio.addEventListener('waiting', () => notify(false));
      audio.addEventListener('loadedmetadata', () => {
        // 再生が止まったまま応答しなくても、次のレスへ進めるようにする
        clearTimeout(watchdog);
        watchdog = setTimeout(() => finish(true), (Number.isFinite(audio.duration) ? audio.duration * 1000 : 10000) + 5000);
      });
      audio.addEventListener('timeupdate', () => {
        if (audio.duration > 0) onProgress(Math.min(1, audio.currentTime / audio.duration));
      });
      audio.addEventListener('ended', () => finish(true));
      audio.addEventListener('error', () => {
        this.onMessage('音声を再生できません');
        finish(true);
      });
      this.stopCurrent = () => finish(false);
      audio.play().catch(() => finish(true));
    });
  }

  speakWindows(text, voice, volume, rate, generation, onProgress) {
    const synth = window.speechSynthesis;
    if (!synth) return Promise.resolve(false);
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = voice;
      utterance.lang = voice?.lang || 'ja-JP';
      utterance.volume = Math.max(0, Math.min(1, volume / 100));
      utterance.rate = webSpeechRate(rate);
      // 終わりの知らせが来ないことがあるので、長さから見積もった時間で打ち切る
      const watchdog = setTimeout(() => finish(true), text.length * 400 / utterance.rate + 8000);
      let settled = false;
      const finish = (completed) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        if (generation === this.generation) {
          this.stopCurrent = null;
          this.setReadingActive(false);
        }
        this.utterance = null;
        if (completed) onProgress(1);
        resolve(completed);
      };
      const notify = active => { if (!settled && generation === this.generation) this.setReadingActive(active && volume > 0); };
      utterance.onstart = () => notify(true);
      utterance.onpause = () => notify(false);
      utterance.onresume = () => notify(true);
      utterance.onboundary = (event) => onProgress(Math.min(1, (event.charIndex + (event.charLength || 0)) / Math.max(1, text.length)));
      utterance.onend = () => finish(true);
      utterance.onerror = (event) => finish(event.error !== 'interrupted' && event.error !== 'canceled');
      this.utterance = utterance; // 途中で破棄されて終わりの知らせが来なくなるのを防ぐ
      this.stopCurrent = () => {
        finish(false);
        synth.cancel();
      };
      synth.cancel();
      synth.speak(utterance);
    });
  }
}

/** 着信音を鳴らす。鳴り終わると解決する */
export function playSound(name, volume) {
  return new Promise((resolve) => {
    const audio = new Audio(`sounds/${name}.mp3`);
    audio.volume = Math.max(0, Math.min(1, volume / 100));
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 10000);
    audio.addEventListener('ended', done);
    audio.addEventListener('error', done);
    audio.play().catch(done);
  });
}

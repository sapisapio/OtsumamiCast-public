// レスを読む順番と取消を管理する。画面や取得処理は呼び出し元が受け持つ。
import { speechFor } from './speech-text.js';
import { playSound } from './speaker.js';

export function createReadingQueue({ getSettings, getThread, getMode, getCurrentNumber, getSpeaker,
  getStreamControl, getRules, getNgWords, responsesByNumber, setCurrent, save, onFinished, isActive,
  sound = playSound, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const READ_GAP_MS = 300;
  let readGeneration = 0;
  let reading = false;
  let pumpTimer = null;
  const wantsSpeech = () => ['speech', 'speechSound'].includes(getSettings().audioMode);
  const rings = () => ['sound', 'speechSound'].includes(getSettings().audioMode);

  /** 読み上げの流れを止める。autoAdvanceOff なら自動送りも切る（⏹） */
  function stopReading(autoAdvanceOff) {
    readGeneration++;
    clearTimer(pumpTimer);
    getSpeaker()?.cancel();
    reading = false;
    if (autoAdvanceOff && getSettings().autoAdvance) save({ autoAdvance: false });
  }

  /** 指定したレスを読む。読み終わったら、自動送りが ON なら次へ進む */
  async function readResponse(number, follow = true) {
    if (!isActive() || getMode() !== 'thread' || !responsesByNumber.has(number)) return;
    stopReading(false);
    const generation = readGeneration;
    setCurrent(number, follow);
    const res = responsesByNumber.get(number);
    const { text, aa } = speechFor(res, getSettings(), { rules: getRules(), ngWords: getNgWords() });
    const counter = getThread().feed ? `${res.sourceNumber ?? number}` : `${number}/${getThread().count}`;
    getStreamControl().showTelop({ title: `${res.sourceTitle || getThread().title} [${counter}]`, text: telopText(res), aa });
    if (!wantsSpeech()) {
      getStreamControl().endTelop();
      return;
    }
    reading = true;
    await getSpeaker().speak(text, { voice: getSettings().voice, volume: getSettings().volume, rate: getSettings().rate }, (fraction) => {
      if (generation === readGeneration) getStreamControl().telopProgress(fraction);
    });
    if (generation !== readGeneration) return;
    getStreamControl().endTelop();
    reading = false;
    if (getCurrentNumber() >= getThread().count) onFinished();
    schedulePump(READ_GAP_MS);
  }

  /** テロップに出す文字。読み上げの長文の上限では切らず、全文を出す（窓に合わせて文字を縮める） */
  function telopText(res) {
    return String(res.body || '');
  }

  function schedulePump(delay = 0) {
    clearTimer(pumpTimer);
    pumpTimer = setTimer(pump, delay);
  }

  /** 自動送りで、まだ読んでいないレスがあれば次を読む */
  function pump() {
    if (!isActive() || getMode() !== 'thread' || reading || !getSettings().autoAdvance) return;
    if (!wantsSpeech()) {
      // 読み上げない設定のときは、読んだことにして最新に合わせる
      if (getCurrentNumber() < getThread().count) setCurrent(getThread().count, true);
      return;
    }
    if (getCurrentNumber() < getThread().count) readResponse(getCurrentNumber() + 1);
  }

  /** 新しいレスが届いたときの知らせ（着信音は1回の更新につき1回） */
  async function notifyNewResponses() {
    if (!isActive()) return;
    if (!rings()) {
      schedulePump();
      return;
    }
    if (getSettings().audioMode === 'speechSound' && getSettings().autoAdvance && !reading) {
      // 鳴り終わってから読む
      const generation = readGeneration;
      reading = true;
      await sound(getSettings().sound, getSettings().soundVolume);
      if (generation !== readGeneration) return;
      reading = false;
    } else {
      sound(getSettings().sound, getSettings().soundVolume);
    }
    schedulePump();
  }

  return { stopReading, readResponse, schedulePump, notifyNewResponses };
}

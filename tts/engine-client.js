/**
 * VOICEVOX / AivisSpeech（この PC で起動しているもの）への接続
 *
 * 接続先は固定の一覧だけ。画面から任意の URL へ送らせない。
 */

const ENGINES = [
  { key: 'VOICEVOX', url: 'http://127.0.0.1:50021' },
  { key: 'AivisSpeech', url: 'http://127.0.0.1:10101' }
];
const PROBE_TIMEOUT_MS = 2000;
const SYNTH_TIMEOUT_MS = 30000;
const MAX_TEXT = 1000;

function engineByKey(key) {
  return ENGINES.find((engine) => engine.key === key) || null;
}

/**
 * 起動しているエンジンの声を一覧にする
 * @returns {Promise<Array<{id: string, label: string, engine: string, style: number}>>}
 */
async function listEngineVoices({ fetch: fetchImpl = globalThis.fetch, engines = ENGINES } = {}) {
  const results = await Promise.all(engines.map(async (engine) => {
    try {
      const response = await fetchImpl(`${engine.url}/speakers`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      if (!response.ok) return [];
      const speakers = await response.json();
      if (!Array.isArray(speakers)) return [];
      const voices = [];
      for (const speaker of speakers) {
        for (const style of Array.isArray(speaker?.styles) ? speaker.styles : []) {
          if (style?.type && style.type !== 'talk') continue;
          const id = Number(style?.id);
          if (!Number.isInteger(id)) continue;
          voices.push({
            id: `${engine.key}:${id}`,
            label: `${engine.key}:${speaker.name}（${style.name}）`,
            engine: engine.key,
            style: id
          });
        }
      }
      return voices;
    } catch {
      return []; // 起動していない、または対応していないエンジン
    }
  }));
  return results.flat();
}

/**
 * 文章を WAV にする
 * @param {{engine: string, style: number, text: string, speed?: number}} request
 * @returns {Promise<Buffer>}
 */
async function synthesize(request, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const engine = engineByKey(request?.engine);
  const style = Number(request?.style);
  const text = String(request?.text || '').slice(0, MAX_TEXT);
  if (!engine || !Number.isInteger(style)) throw new Error('声の指定が正しくありません');
  const speed = Math.max(0.5, Math.min(2, Number(request.speed) || 1));
  const signal = AbortSignal.timeout(SYNTH_TIMEOUT_MS);

  const queryResponse = await fetchImpl(`${engine.url}/audio_query?speaker=${style}&text=${encodeURIComponent(text)}`, { method: 'POST', signal });
  if (!queryResponse.ok) throw new Error(`${engine.key} が応答しません（HTTP ${queryResponse.status}）`);
  const query = await queryResponse.json();
  query.speedScale = speed;

  const audio = await fetchImpl(`${engine.url}/synthesis?speaker=${style}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(query),
    signal
  });
  if (!audio.ok) throw new Error(`${engine.key} で音声を作れません（HTTP ${audio.status}）`);
  return Buffer.from(await audio.arrayBuffer());
}

module.exports = { ENGINES, listEngineVoices, synthesize };

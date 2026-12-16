// 読み上げる文章を作る（DOM を使わない部分）

// 既定の読み替え。1行に「単語/読み」または「単語/読み/オプション」。単語は正規表現（オプション i・m・s）
export const DEFAULT_PRONUNCIATIONS = [
  String.raw`(http|ttp)s?(:\/\/[-_.!~*'()a-zA-Z0-9;\/?:@&=+$,%#]+)/リンク`,
  'ww+/ワラワラ',
  'ｗｗ+/ワラワラ',
  String.raw`(w|ｗ)\s*$/ワラ`,
  String.raw`(w|ｗ)\s*\n/ワラ`,
  '～/ー',
  '下手/ヘタ',
  'リア充/リアジュウ',
  '今年/コトシ',
  '今日/キョウ',
  '今回/コンカイ',
  '今月/コンゲツ',
  '今週/コンシュウ',
  '今/イマ',
  '(tktk|ｔｋｔｋ)/テケテケ',
  '(wktk|ｗｋｔｋ)/ワクテカ',
  '(gdgd|ｇｄｇｄ)/グダグダ',
  '(ktkr|ｋｔｋｒ)/キタコレ',
  '(kwsk|ｋｗｓｋ)/クワシク',
  'あああ+/アー',
  'ううう+/ウー',
  'えええ+/エー',
  'いいい+/イー',
  'おおお+/オー',
  String.raw`(\(笑\)|（笑）)/ワラ`,
  '(wiki|ｗｉｋｉ)/ウィキ/i',
  String.raw`（ｒｙ|\(ry/イカリャク`,
  '厨/チュウ',
  '正直/ショウジキ'
].join('\n');

// これを含むレスはアスキーアートとみなす
const AA_MARKS = ['д', '（●）', '从', '）)ﾉヽ', '∀', '<●>', '（__人__）'];
const LONG_SUFFIX = '\n(長文のため以下省略)';

/**
 * 読み替えの一覧を正規表現にする。書き方が正しくない行は飛ばす
 * @returns {Array<{pattern: RegExp, reading: string}>}
 */
export function parseRules(text) {
  const rules = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(/(?<!\\)\//);
    if (parts.length < 2 || !parts[0]) continue;
    const options = (parts[2] || '').replace(/[^ims]/g, '');
    try {
      rules.push({ pattern: new RegExp(parts[0], `g${[...new Set(options)].join('')}`), reading: parts[1] });
    } catch { /* 正規表現として読めない行 */ }
  }
  return rules;
}

/** NG ワード（1行に1つ） */
export function parseWords(text) {
  return String(text ?? '').split(/\r?\n/).map((w) => w.trim()).filter(Boolean);
}

export function isAsciiArt(text, aaLength) {
  return text.length >= aaLength || AA_MARKS.some((mark) => text.includes(mark));
}

/**
 * 1つのレスから、読み上げる文章を作る
 * @param {{number: number, name: string, mail: string, body: string}} res
 * @param {{speakNumber: boolean, maxChars: number, aaLength: number, aaText: string}} options
 * @param {{rules: Array, ngWords: string[]}} lists
 */
export function speechFor(res, options, { rules = [], ngWords = [] } = {}) {
  const prefix = options.speakNumber ? `レス${res.number}\n` : '';
  const raw = `${res.name}\n${res.mail}\n${res.body}`;
  if (ngWords.some((word) => raw.includes(word))) return { text: `${prefix}(NG Word)`, aa: false };

  const body = String(res.body || '');
  if (isAsciiArt(body, options.aaLength)) {
    // アスキーアートでも「」の中の台詞は読む
    const lines = [...body.matchAll(/「(.+?)」/g)].map((m) => m[1]);
    return { text: `${prefix}${lines.length ? `${lines.join('\n')}\n` : ''}${options.aaText}`, aa: true };
  }

  let text = body;
  for (const { pattern, reading } of rules) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, reading);
  }
  if (text.length > options.maxChars) text = text.slice(0, options.maxChars) + LONG_SUFFIX;
  return { text: prefix + text, aa: false };
}

/** SAPI の速さ（-10〜10）を VOICEVOX の速度倍率（0.5〜2）にする */
export function speedScale(rate) {
  return Math.max(0.5, Math.min(2, Math.pow(3, (Number(rate) || 0) / 10)));
}

/** SAPI の速さ（-10〜10）を Web Speech の rate（0.33〜3）にする */
export function webSpeechRate(rate) {
  return Math.pow(3, (Number(rate) || 0) / 10);
}

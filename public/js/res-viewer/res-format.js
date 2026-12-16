// レス表示用の整形（DOM を使わない部分）

const BODY_TOKEN = /(h?ttps?:\/\/[-_.!~*'()a-zA-Z0-9;/?:@&=+$,%#]+)|(?:>>|＞＞|&gt;&gt;)([0-9０-９]{1,5})(?:[-－]([0-9０-９]{1,5}))?/g;

function toAsciiNumber(value) {
  return Number(String(value).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
}

/**
 * 本文を、ただの文字・URL・レスアンカーに分ける
 * @returns {Array<{type: 'text'|'url'|'anchor', text: string, href?: string, from?: number, to?: number}>}
 */
export function tokenizeBody(text) {
  const tokens = [];
  const source = String(text || '');
  let last = 0;
  BODY_TOKEN.lastIndex = 0;
  for (let m = BODY_TOKEN.exec(source); m; m = BODY_TOKEN.exec(source)) {
    if (m.index > last) tokens.push({ type: 'text', text: source.slice(last, m.index) });
    if (m[1]) {
      const href = m[1].startsWith('ttp') ? `h${m[1]}` : m[1];
      tokens.push({ type: 'url', text: m[1], href });
    } else {
      const from = toAsciiNumber(m[2]);
      const to = m[3] ? toAsciiNumber(m[3]) : from;
      tokens.push({ type: 'anchor', text: m[0], from, to: Math.max(from, Math.min(to, from + 50)) });
    }
    last = m.index + m[0].length;
  }
  if (last < source.length) tokens.push({ type: 'text', text: source.slice(last) });
  return tokens;
}

/** 日時の文字列から、日付（曜日まで）と時刻（分まで）を取り出す */
export function splitDateTime(value) {
  const text = String(value || '');
  const date = /\d{4}\/\d{1,2}\/\d{1,2}(?:[（(][^）)]*[）)])?/.exec(text);
  const time = /\d{1,2}:\d{2}/.exec(text);
  return { date: date ? date[0] : '', time: time ? time[0] : '' };
}

/** 名前欄の色分け（sage は紫、それ以外のメール欄は青） */
export function authorClass(mail) {
  const value = String(mail || '');
  if (!value) return '';
  return /sage/i.test(value) ? 'sage' : 'mail';
}

/** ID ごとの書き込み数を数えるか（全員同じ「???」などは数えない） */
export function countableId(id) {
  const value = String(id || '').trim();
  return value.length > 0 && !/^\?+$/.test(value);
}

/** レス番号の色の段階：被参照1回で紫、3回で赤 */
export function refLevel(count) {
  return count >= 3 ? 'ref3' : count >= 1 ? 'ref1' : '';
}

/** ID の色の段階：2回で青、5回で赤 */
export function idLevel(count) {
  return count >= 5 ? 'id5' : count >= 2 ? 'id2' : '';
}

// スレ立ての下書き：前のスレタイの最後の数字に1を足す。
// 全角の数字は全角のまま、頭の0は桁数を保つ（009 → 010）。数字が無ければ null。

const FULL_ZERO = 0xFF10;

function toHalf(text) {
  return text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - FULL_ZERO + 48));
}

function toFull(text) {
  return text.replace(/[0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 48 + FULL_ZERO));
}

/** 「さぴおスレ12」→「さぴおスレ13」。最後の数字の並びだけを数える */
export function nextThreadTitle(title) {
  if (typeof title !== 'string') return null;
  const match = /([0-9]+|[０-９]+)(?=[^0-9０-９]*$)/.exec(title);
  if (!match) return null;
  const digits = match[1];
  const full = /[０-９]/.test(digits);
  const half = full ? toHalf(digits) : digits;
  if (half.length > 15) return null;
  const next = String(Number(half) + 1).padStart(half.length, '0');
  return title.slice(0, match.index) + (full ? toFull(next) : next) + title.slice(match.index + digits.length);
}

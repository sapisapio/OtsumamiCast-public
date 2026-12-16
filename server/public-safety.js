/**
 * 外から来た値・外へ返す文の安全のための小さな部品（表の入口とリスナー向け）。
 */

// 内部の様子（フォルダの場所・システムの失敗の番号）が分かる文か
const INTERNAL_HINT = /[A-Za-z]:[\\/]|\\\\|(?:^|\s)\/(?:[\w.-]+\/)+|node_modules|\bat\s+\S+\s+\(|E[A-Z]{3,}\b/;

/**
 * リスナーへ返してよい失敗の文。システムの失敗（code 付き）や、パスを含む文・長すぎる文は、決まった文に置き換える。
 * @param {unknown} error
 * @param {string} fallback 置き換えるときの文
 */
function safeErrorMessage(error, fallback = '処理に失敗しました') {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (!message || error?.code || message.length > 200 || INTERNAL_HINT.test(message)) return fallback;
  return message;
}

/**
 * ログや保存に使う外からの文字を、決まった長さまでに切る。文字列でなければ空。
 * @param {unknown} value
 * @param {number} max
 */
function clampText(value, max) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) + '…' : value;
}

/**
 * express の最後に置く失敗の受け口。中身（スタックやパス）は返さず、状態の番号だけを返す。
 */
function errorHandler(error, _req, res, next) {
  if (res.headersSent) return next(error);
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
  if (status >= 500) console.error('[HTTP] 処理に失敗:', error?.message || error);
  res.status(status).end();
}

module.exports = { safeErrorMessage, clampText, errorHandler };

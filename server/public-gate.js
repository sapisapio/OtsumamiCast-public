/**
 * 表の入口（リスナーが外から繋ぐポート）で受け付けるものを決める。
 *
 * 表の入口と自分用の入口は同じ中身（express の app）を使うが、表の入口から来た要求は
 * ここで「リスナーが使うものだけ」に絞る。窓口ごとに「このPCからか」を確かめる従来の守りに
 * 加えて、入口の段階で配信者用のもの（設定の読み書き・管理の画面・オーバーレイなど）を
 * 外から見えなくする。リスナーはブラウザで参加画面を開き、やり取りは WebSocket で行う。
 */

// ブラウザで参加するリスナーが開く画面
const LISTENER_PAGES = new Set([
  '/listener.html',
  '/guide-tab.html',
  '/profile-tab.html',
  '/otsumami-tab.html',
  '/stamps-tab.html',
  '/drawing-tab.html',
  '/ohinerimaki-tab.html',
  '/icon.ico',
  '/icon.png'
]);

// 画面の部品（スクリプト・見た目・画像・フォント・音）と、スタンプ・画像、公開してよい API
const LISTENER_PREFIXES = ['/js/', '/css/', '/assets/', '/fonts/', '/sounds/', '/images/', '/stamps/', '/api/public/'];

function isListenerPath(pathname) {
  if (LISTENER_PAGES.has(pathname)) return true;
  return LISTENER_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * @param {import('http').Server} publicServer 表の入口のサーバー
 */
function publicGate(publicServer) {
  return (req, res, next) => {
    // 自分用の入口から来た要求は、そのまま通す
    if (req.socket?.server !== publicServer) return next();
    // 表の入口から来た要求の印（回数の制限などで使う）
    req.fromPublicEntrance = true;
    // リスナーは読むだけ（送るものは WebSocket で届く）
    const readOnly = req.method === 'GET' || req.method === 'HEAD';
    // 表の入口の入り口（http://IP:ポート/）は、リスナー用の参加画面
    if (readOnly && (req.path === '/' || req.path === '/index.html')) {
      req.url = '/listener.html' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
      return next();
    }
    if (readOnly && isListenerPath(req.path)) return next();
    // 何があるかを外に知らせないよう、どれも「無い」と答える
    res.status(404).end();
  };
}

module.exports = { publicGate, isListenerPath, LISTENER_PAGES, LISTENER_PREFIXES };

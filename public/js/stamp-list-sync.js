// スタンプ一覧の受け取り方。
// サーバーは一覧が変わると「変わった（版）」の小さな知らせだけを送り、画面がここから
// /api/public/stamp-list を取りに行く（サーバーが圧縮して返す）。手元と同じ版なら取りに行かない。
// 知らせが続けて来ても、取りに行くのは1本ずつ。終わったときに新しい版が来ていればもう一度だけ取る。
import { assetOrigin } from './connection-target.js';

let haveVersion = null;
let wantedVersion = null;
let running = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 知らせで受け取れるのは、ページと同じ配信者につないでいるときだけ
// （別の配信者のサーバーへは、ブラウザの決まりで一覧を取りに行けないため、今までどおり一覧ごと受け取る）。
export function canUseStampListNotice(socket) {
  try {
    return assetOrigin(socket) === window.location.origin;
  } catch {
    return false;
  }
}

// つなぎ直したら、手元の版は信用しない（別の配信者・起動し直した配信者かもしれない）
export function resetStampListVersion() {
  haveVersion = null;
  wantedVersion = null;
}

export function onStampListChanged(version, socket, apply) {
  if (typeof version !== 'string' || !version || version === haveVersion) return;
  wantedVersion = version;
  if (running) return;
  running = true;
  (async () => {
    let failures = 0;
    while (wantedVersion && wantedVersion !== haveVersion) {
      const target = wantedVersion;
      try {
        const url = new URL('/api/public/stamp-list', assetOrigin(socket));
        if (haveVersion) url.searchParams.set('have', haveVersion);
        const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
        if (response.status === 429) {
          await sleep(10 * 1000);
          continue;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data || data.success !== true || typeof data.version !== 'string') throw new Error('一覧の形が違います');
        if (!data.unchanged) apply(data);
        haveVersion = data.version;
        if (wantedVersion === target) wantedVersion = null;
        failures = 0;
      } catch (error) {
        failures += 1;
        console.warn('[Stamps] 一覧を取れませんでした:', error?.message || error);
        if (failures >= 3) break;
        await sleep(2000 * failures);
      }
    }
    running = false;
  })();
}

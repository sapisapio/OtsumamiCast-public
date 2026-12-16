import { initDrumDraw } from './drum-draw-host.js';
import { initOverlayGames } from './overlay-games-host.js';

export async function initDrumTab() {
  initOverlayGames({ gameId: 'drum', rootId: 'drumOverlayPlace', showToggle: false }).catch(error => console.error('配信の画面の置き方の準備に失敗しました', error));
  return initDrumDraw();
}

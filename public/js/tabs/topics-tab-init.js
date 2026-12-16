import { initTopicGacha } from './topic-gacha-host.js';
import { initOverlayGames } from './overlay-games-host.js';

export async function initTopicsTab() {
  await initTopicGacha();
  initOverlayGames({ gameId: 'topics', rootId: 'topicsOverlayPlace', showToggle: false }).catch(error => {
    console.error('配信の画面の置き方の準備に失敗しました', error);
  });
}

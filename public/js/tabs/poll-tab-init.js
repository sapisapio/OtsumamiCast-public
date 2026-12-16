import { initListenerPoll } from './listener-poll-host.js';
import { initOverlayGames } from './overlay-games-host.js';

export async function initPollTab() {
  initOverlayGames({ gameId: 'poll', rootId: 'pollOverlayPlace', showToggle: false }).catch(error => console.error('配信の画面の置き方の準備に失敗しました', error));
  return initListenerPoll();
}

// あそびタブで今回試せるものを起動する。
import { initReplyPet } from './reply-pet-host.js';
import { initExpedition } from './expedition-host.js';
import { initOverlayGames } from './overlay-games-host.js';

export async function initAsobiTab() {
  await Promise.all([
    initReplyPet().catch(error => console.error('おつまみっこの準備に失敗しました', error)),
    initExpedition().catch(error => console.error('遠征隊の準備に失敗しました', error)),
    initOverlayGames({ gameIds: ['pet', 'expedition'], rootId: 'asobiOverlayPlace' }).catch(error => console.error('配信の画面の置き方の準備に失敗しました', error))
  ]);
}

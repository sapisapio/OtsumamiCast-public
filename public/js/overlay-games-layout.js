// 配信の画面のレス遊びを四隅に置く。同じ隅のものは縦に積むので重ならない（自由な位置への移動はやめた）
(() => {
  const api = window.electronAPI?.overlayGames, base = document.getElementById('replyGamesOverlay');
  if (!api || !base) return;
  const panels = { lottery:'replyLotteryOverlay', slot:'replySlotOverlay', pet:'replyPetOverlay',
    poll:'listenerPollOverlay', matching:'matchingOverlay', drum:'drumDrawOverlay', topics:'topicGachaOverlay', expedition:'expeditionOverlay' };
  // 話題・募集・投票・抽選のカードは同じ大きさにそろえる（100%＝以前の話題の大きさ）
  const cardZoom = { matching:1.5, poll:1.5, drum:1.5, topics:1.5 };
  const corners = { 'top-left': base };
  for (const id of ['top-right', 'bottom-left', 'bottom-right']) {
    const box = document.createElement('div');
    box.className = 'reply-games-corner';
    box.dataset.corner = id;
    base.after(box);
    corners[id] = box;
  }

  const cards = new Map();
  let latest;
  for (const [id, element] of Object.entries(panels)) {
    const panel = document.getElementById(element);
    if (!panel) continue;
    // 企画カードは枠で包む（隠れている時に枠ごと詰める・抽選の広さの測り方がこの枠を前提にしている）
    const box = cardZoom[id] ? Object.assign(document.createElement('div'), { className:'participation-placement' }) : panel;
    if (panel !== box) { panel.before(box); box.append(panel); }
    cards.set(id, { panel, box });
  }

  const displayActions = {
    matching: ['募集', window.electronAPI.matching?.hideDisplay],
    poll: ['投票', window.electronAPI.listenerPoll?.hideDisplay],
    drum: ['抽選', window.electronAPI.drumDraw?.hideDisplay]
  };
  let hovered = '';
  function setHovered(id) {
    if (id === hovered) return;
    if (hovered) window.electronAPI.setOverlayHover(hovered, false).catch(() => {});
    hovered = id;
    if (id) window.electronAPI.setOverlayHover(id, true).catch(() => {});
  }
  const observer = new ResizeObserver(() => {
    if (hovered && !cards.get(hovered).panel.checkVisibility()) setHovered('');
  });
  for (const [id, [name, hide]] of Object.entries(displayActions)) {
    const panel = cards.get(id)?.panel;
    if (!panel || !hide) continue;
    let hiding = false;
    panel.classList.add('overlay-card-dismissable');
    panel.title = `クリックして${name}を下ろす`;
    panel.addEventListener('mouseenter', () => setHovered(id));
    panel.addEventListener('mouseleave', () => { if (hovered === id) setHovered(''); });
    panel.addEventListener('click', async () => {
      if (hiding || document.body.classList.contains('drawing-mode') || !panel.checkVisibility()) return;
      hiding = true;
      try { await hide(); }
      catch (error) { console.error(`[${name}] 表示を下ろせませんでした`, error); }
      finally { hiding = false; }
    });
    observer.observe(panel);
  }
  window.addEventListener('blur', () => setHovered(''));
  window.addEventListener('pagehide', () => { setHovered(''); observer.disconnect(); }, { once: true });

  function apply(state) {
    if (!state || !Array.isArray(state.games) || (latest && state.revision < latest.revision)) return;
    latest = state;
    const byId = new Map(state.games.map(game => [game.id, game]));
    for (const [id, { box, panel }] of cards) {
      const game = byId.get(id);
      (corners[game?.corner] || base).append(box);
      const scale = Number.isInteger(game?.scale) ? Math.min(200, Math.max(50, game.scale)) : 100;
      panel.style.zoom = String(scale / 100 * (cardZoom[id] || 1));
      panel.classList.toggle('overlay-game-off', game?.show === false);
    }
  }

  let seen = 0;
  const off = api.onChanged(state => { seen++; apply(state); });
  api.getState().then(state => { if (!seen) apply(state); }).catch(() => {});
  window.addEventListener('pagehide', off, { once: true });
})();

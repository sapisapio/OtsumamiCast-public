((root) => {
  const phases = { preview:'候補を確認', shuffling:'シャッフル中', choose:'伏せ札を1つ選択', picked:'当選', complete:'当選' };
  const node = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

  function create(panel, { pick, page } = {}) {
    const header = node('div', 'covered-draw-heading');
    const number = node('strong', '');
    const stats = node('span', 'covered-draw-stats');
    header.append(number, stats);
    const stage = node('div', 'covered-draw-stage');
    const pager = node('div', 'covered-draw-pager');
    const previous = node('button', '', '前へ');
    const pageText = node('span', '');
    const next = node('button', '', '次へ');
    for (const button of [previous, next]) button.type = 'button';
    previous.onclick = () => page?.(-1);
    next.onclick = () => page?.(1);
    if (page) pager.append(previous, pageText, next);
    else pager.append(pageText);
    const footer = node('div', 'covered-draw-result');
    footer.setAttribute('role', 'status');
    const status = node('span', 'covered-draw-status');
    const winner = node('strong', 'covered-draw-winner');
    footer.append(status, winner);
    panel.replaceChildren(header, stage, pager, footer);
    const motion = matchMedia('(prefers-reduced-motion: no-preference)');
    let last = null;

    function shuffle(list, elapsed) {
      const duration = 1350;
      if (!motion.matches || elapsed >= duration) return;
      const pile = node('div', 'covered-draw-pile');
      pile.setAttribute('aria-hidden', 'true');
      stage.append(pile);
      const bounds = stage.getBoundingClientRect();
      for (const slot of list.children) {
        const rect = slot.getBoundingClientRect();
        const x = (bounds.left + bounds.width / 2 - (rect.left + rect.width / 2)) / (panel.currentCSSZoom || 1);
        const y = (bounds.top + bounds.height / 2 - (rect.top + rect.height / 2)) / (panel.currentCSSZoom || 1);
        const atPile = `translate(${x}px,${y}px) scale(.45)`;
        const animation = slot.animate([
          { transform:'none', opacity:1, offset:0 },
          { transform:'none', opacity:1, offset:.16 },
          { transform:atPile, opacity:0, offset:.43 },
          { transform:atPile, opacity:0, offset:.70 },
          { transform:'none', opacity:1, offset:.96 },
          { transform:'none', opacity:1, offset:1 },
        ], { duration, fill:'both', easing:'ease-in-out' });
        animation.currentTime = elapsed;
      }
      const deck = pile.animate([
        { opacity:0, offset:0 }, { opacity:0, offset:.31 }, { opacity:1, offset:.43 },
        { opacity:1, transform:'translateX(-12px) rotate(-6deg)', offset:.50 },
        { opacity:1, transform:'translateX(10px) rotate(5deg)', offset:.60 },
        { opacity:1, transform:'none', offset:.70 }, { opacity:0, offset:.83 }, { opacity:0, offset:1 },
      ], { duration, fill:'both' });
      deck.currentTime = elapsed;
    }

    function render(round) {
      panel.hidden = !round;
      if (!round) { last = null; return; }
      const { phase, count, perPage, columns } = round;
      const start = round.page * perPage;
      const pages = Math.ceil(count / perPage);
      const countText = (100 / count).toLocaleString('ja-JP', { maximumFractionDigits: 1 });
      number.textContent = `抽選 #${String(round.number).padStart(2,'0')}`;
      stats.textContent = `候補${count}件・各${countText}%`;
      status.textContent = phases[phase];
      winner.textContent = round.winner ?? '';
      winner.title = round.winner ?? '';
      pager.hidden = pages <= 1;
      pageText.textContent = `${round.page + 1} / ${pages} ページ`;
      previous.disabled = round.page <= 0 || ['shuffling','picked'].includes(phase);
      next.disabled = round.page >= pages - 1 || ['shuffling','picked'].includes(phase);
      const list = node('div', 'covered-draw-slots');
      list.style.setProperty('--draw-columns', columns);
      for (let index = start; index < Math.min(start + perPage, count); index++) {
        const selected = index === round.picked;
        const label = round.labels?.[index] ?? (selected ? round.winner : undefined);
        const canPick = !!pick && phase === 'choose';
        const item = node(canPick ? 'button' : 'div', 'covered-draw-slot');
        const numeral = node('span', 'covered-draw-index', String(index + 1).padStart(2,'0'));
        item.append(numeral);
        if (selected) item.classList.add('is-picked');
        if (label === undefined) item.classList.add('is-covered');
        else {
          const content = node('span', 'covered-draw-label', label);
          item.append(content);
          item.title = label;
        }
        if (canPick) {
          item.type = 'button';
          item.setAttribute('aria-label', `${index + 1}番の伏せ札`);
          item.onclick = () => pick(index);
        }
        list.append(item);
        if (motion.matches && last?.number === round.number && last.phase !== phase && label !== undefined && (phase === 'picked' || (phase === 'complete' && !selected))) {
          item.animate([{ transform:'scaleY(.12)', opacity:.45 }, { transform:'scaleY(1)', opacity:1 }],
            { duration:180, delay:phase === 'complete' ? (index - start) * 24 : 0, easing:'ease-out', fill:'backwards' });
        }
      }
      stage.replaceChildren(list);
      if (phase === 'shuffling') shuffle(list, Math.max(0, Date.now() - round.startedAt));
      last = round;
    }

    return { render };
  }

  root.CoveredDrawView = { create };
})(globalThis);

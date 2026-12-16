((root) => {
  function create(panel, change = null, { compact = false } = {}) {
    if (compact) panel.classList.replace('listener-poll', 'display-card');
    const title = Object.assign(document.createElement('div'), { className: compact ? 'display-card-title' : 'poll-title', textContent: '募集' });
    const question = Object.assign(document.createElement('div'), { className: compact ? 'display-card-text' : 'poll-question' });
    const progress = Object.assign(document.createElement('div'), { className: compact ? 'display-card-detail' : 'poll-foot' });
    progress.setAttribute('role', 'status');
    if (compact) {
      const line = Object.assign(document.createElement('div'), { className:'display-matching-line' });
      line.append(question, progress);
      panel.replaceChildren(title, line);
    } else {
      panel.replaceChildren(title, question, progress);
    }
    let current;
    let revision = -1;
    let name, submit, form, cancelTimer;
    if (change) {
      form = document.createElement('form');
      form.className = 'participation-row';
      name = Object.assign(document.createElement('input'), { type: 'text', maxLength: 40, placeholder: '参加名', required: true });
      name.setAttribute('aria-label', '参加名');
      submit = Object.assign(document.createElement('button'), { type: 'submit', className: 'poll-option' });
      form.append(name, submit);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (submit.disabled || !current || current.closed || (!current.mine && (current.full || !name.value.trim()))) return;
        change(current.mine ? 'leave' : 'join', current.id, name.value.trim());
      });
      panel.append(form);
    }
    return {
      render(state) {
        if (!state || state.revision < revision) return;
        clearTimeout(cancelTimer);
        revision = state.revision;
        current = state.current;
        panel.hidden = !current;
        if (compact) panel.classList.toggle('matching-is-full', !!current?.full && !current.closed);
        if (!current) return;
        question.textContent = current.title;
        if (compact) {
          progress.textContent = current.closed ? '締切' : `あと${Math.max(0, current.limit - current.count)}人`;
          return;
        }
        const status = current.closed ? '締め切り' : current.full ? '定員に達しました' : '受付中';
        const joined = current.mine ? '・参加表明済み' : current.taken ? '・この回線から参加表明済み' : '';
        progress.textContent = `${current.count} / ${current.limit}人・${status}${joined}`;
        if (!form) return;
        form.hidden = current.closed || (!current.mine && (current.full || current.taken));
        name.hidden = current.mine;
        name.required = !current.mine;
        submit.textContent = current.mine ? '取り消す' : '今すぐ参加できます';
        submit.disabled = current.mine && !current.closed && current.cancelWaitMs > 0;
        if (submit.disabled) {
          submit.title = '参加後5秒で取り消せます';
          cancelTimer = setTimeout(() => {
            submit.disabled = false;
            submit.removeAttribute('title');
          }, current.cancelWaitMs);
        } else {
          submit.removeAttribute('title');
        }
      },
      reset() {
        clearTimeout(cancelTimer);
        revision = -1;
        current = null;
        panel.hidden = true;
      }
    };
  }
  root.MatchingView = { create };
})(globalThis);

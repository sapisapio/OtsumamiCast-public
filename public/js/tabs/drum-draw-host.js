import '../drum-draw-view.js';

export async function initDrumDraw() {
  const api = window.electronAPI.drumDraw;
  const get = id => document.getElementById(id);
  const options = get('drumOptions');
  const prepare = get('drumPrepare');
  const start = get('drumStart');
  const optionsField = get('drumOptionsField');
  const show = get('drumShowOnStream');
  const clear = get('drumClear');
  const status = get('drumStatus');
  const view = CoveredDrawView.create(get('drumWindow'), {
    pick: index => run(() => api.action('choose', current.round.number, index)),
    page: direction => run(() => api.action('page', current.round.number, direction)),
  });
  let current;
  let busy = false;

  function controls() {
    const phase = current?.round?.phase;
    const editing = !phase || phase === 'complete';
    const active = ['choose','picked','shuffling'].includes(phase);
    optionsField.hidden = prepare.hidden = !editing;
    options.disabled = prepare.disabled = busy || !editing;
    start.hidden = phase !== 'preview';
    start.disabled = busy;
    clear.hidden = !phase || active;
    clear.disabled = busy;
    clear.textContent = phase === 'preview' ? '候補を直す' : '下ろす';
    show.disabled = busy;
    if (current) show.checked = current.show;
  }

  function render(state) {
    if (!state || (current && current.revision >= state.revision)) return;
    current = state;
    view.render(state.round);
    controls();
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    controls();
    status.textContent = '';
    try { render(await action()); }
    catch (error) { status.textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    finally { busy = false; controls(); }
  }

  const entries = () => options.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  prepare.addEventListener('click', () => run(() => api.prepare(entries())));
  start.addEventListener('click', () => run(() => api.action('start', current.round.number)));
  clear.addEventListener('click', () => run(() => api.action('dismiss', current.round.number)));
  show.addEventListener('change', () => {
    const enabled = show.checked;
    run(() => api.show(enabled));
  });
  const off = api.onChanged(render);
  window.addEventListener('pagehide', off, { once:true });
  render(await api.getState());
}

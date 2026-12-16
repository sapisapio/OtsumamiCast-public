import '../matching-view.js';
import { initOverlayGames } from './overlay-games-host.js';

export function initMatchingTab() {
  const api = window.electronAPI.matching;
  const get = id => document.getElementById(id);
  const form = get('matchingForm');
  const block = get('matchingCurrent');
  const onStream = get('matchingOnStream');
  const names = get('matchingNames');
  const close = get('matchingClose');
  const clear = get('matchingClear');
  const status = get('matchingStatus');
  initOverlayGames({ gameId: 'matching', rootId: 'matchingOverlayPlace', showToggle: false }).catch(error => console.error('配信の画面の置き方の準備に失敗しました', error));
  const view = MatchingView.create(get('matchingPreview'), null, { compact:true });
  let revision = -1;
  let state;
  let busy = false;

  function render(next) {
    if (!next || next.revision < revision) return;
    revision = next.revision;
    state = next;
    const current = next.current;
    view.render(next);
    form.hidden = !!current && !current.closed;
    block.hidden = !current;
    close.hidden = !current || current.closed;
    clear.hidden = !current?.closed;
    onStream.checked = next.show;
    names.replaceChildren(...next.names.map(name => Object.assign(document.createElement('li'), { textContent: name })));
  }

  async function run(action, value) {
    if (busy) return;
    busy = true;
    status.textContent = '';
    try { render(await api.action(action, value)); }
    catch (error) { status.textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    finally { if (state) onStream.checked = state.show; busy = false; }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    run('start', { title: form.elements.namedItem('title').value, limit: form.elements.namedItem('limit').valueAsNumber });
  });
  onStream.addEventListener('change', () => run('show', onStream.checked));
  close.addEventListener('click', () => run('close'));
  clear.addEventListener('click', () => run('clear'));
  const off = api.onChanged(render);
  window.addEventListener('pagehide', off, { once: true });
  return api.getState().then(render);
}

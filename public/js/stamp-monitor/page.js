import { createStampMonitor } from './view.js';

const api = window.stampMonitorAPI;
const root = document.getElementById('stampMonitor');
let view;
let latest;
api.onChanged((state) => { latest = state; view?.update(state); });
api.getState().then((state) => {
  view = createStampMonitor(root, { onTop: (enabled) => api.setAlwaysOnTop(enabled), alwaysOnTop: state.alwaysOnTop });
  view.update(latest || state);
}).catch(() => { root.textContent = 'スタンプ確認を準備できませんでした。窓を開き直してください。'; });

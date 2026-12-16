import { createStampMonitor } from './view.js';
import { addAppStamp } from '../stamps-app.js';

// 届いたお絵かきスタンプを読み込み、スタンプ一覧へ登録する。
async function registerDrawing(item) {
  const response = await fetch(item.url, { cache: 'no-store' });
  if (!response.ok) throw new Error('読み込めません');
  const blob = await response.blob();
  const fileData = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return addAppStamp('file', { filename: 'お絵かきスタンプ.png', fileData });
}

let view = null;
let loading = false;

export async function initHostStampMonitor() {
  const root = document.getElementById('hostStampMonitor');
  const tools = document.getElementById('stampTools');
  const summary = document.getElementById('stampToolsSummary');
  const api = window.electronAPI?.stampMonitor;
  const host = (window.state?.role || window.otsumamiRole) === 'host' && !!api;
  if (root) root.hidden = !host;
  if (tools) { tools.classList.toggle('is-host', host); if (!host) tools.open = true; }
  if (summary) summary.hidden = !host;
  if (!host || !root || view || loading) return;
  loading = true;
  let unsubscribe;
  try {
    let latest;
    // 準備中の新着も保持する。失敗した場合は、この購読を解除してから再試行できるようにする。
    unsubscribe = api.onChanged((state) => { latest = state; view?.update(state); });
    const state = await api.getState();
    view = createStampMonitor(root, {
      size: state.size,
      onSize: (size) => api.setSize(size).catch(() => view.report('大きさを保存できませんでした')),
      onOpen: () => api.open().catch(() => view.report('別窓を開けませんでした')),
      onTools: () => { tools.open = true; summary.scrollIntoView({ block: 'nearest' }); },
      onRegister: registerDrawing
    });
    view.update(latest || state);
  } catch {
    unsubscribe?.();
    view = null;
    root.textContent = 'スタンプ確認を準備できませんでした。アプリを再起動してください。';
  } finally { loading = false; }
}

// 配信接続とは独立した、PC本体だけのスタンプ登録。
function showState(state) {
  window.otsumamiStamp?.updateCategories?.(state.categories || []);
  window.otsumamiStamp?.updateStampListFromServer?.(state.stamps || []);
}
function report(error) {
  const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  if (window.alertWithFocus) window.alertWithFocus(message);
  else window.alert(message);
}
export async function refreshAppStamps() {
  const api = window.electronAPI?.stampAdmin;
  if (!api) return;
  try { showState(await api.list()); }
  catch (error) { report(error); }
}
export async function addAppStamp(kind, input) {
  const api = window.electronAPI?.stampAdmin;
  if (!api) return false;
  try { showState(await api.add(kind, input)); return true; }
  catch (error) { report(error); return false; }
}

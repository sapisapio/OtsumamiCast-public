// リスナー自身の見え方だけをブラウザに保存する。配信者の設定は変更しない。
// マウスを乗せて拡大は「見やすくするだけ」なので各自の好み。配信者の値はリスナーの初期値にもしない（初期値は切）。
const names = ['thumbnailHoverZoom'];
const key = (name) => 'listener-stamp-view-' + name;

export function stampViewConfig(config, prefs = window.appPrefs, app = !!window.electronAPI) {
  if (app) return config;
  const result = { ...config };
  for (const name of names) {
    result[name] = prefs?.getItem(key(name)) === 'true';
  }
  return result;
}
export function saveStampViewPreference(name, enabled, prefs = window.appPrefs) {
  if (names.includes(name)) prefs?.setItem(key(name), String(!!enabled));
}

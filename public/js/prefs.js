// 画面の細かい設定（テーマ・スタンプの表示サイズなど）の読み書き。
// アプリでは設定ファイル（app-settings.json）に、ブラウザで参加したリスナーは
// これまでどおりブラウザ（localStorage）に保存する。使い方は localStorage と同じ。
(function () {
  const file = window.electronAPI && window.electronAPI.prefs;
  const browser = {
    getItem(key) {
      try { return window.localStorage.getItem(key); } catch { return null; }
    },
    setItem(key, value) {
      try { window.localStorage.setItem(key, String(value)); } catch { /* 保存できなくても動かす */ }
    },
    removeItem(key) {
      try { window.localStorage.removeItem(key); } catch { /* 同上 */ }
    }
  };
  window.appPrefs = file
    ? {
        getItem: (key) => file.get(key),
        setItem: (key, value) => file.set(key, String(value)),
        removeItem: (key) => file.set(key, null)
      }
    : browser;
})();

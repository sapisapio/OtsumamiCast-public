// 設定はすぐ画面へ反映し、古い保存結果で新しい操作を巻き戻さない。
// ファイルへの連続保存の集約はメインプロセスが行い、終了時にも書き出す。
export function createSettingsController({ api, getSettings, setSettings, apply, onError }) {
  let revision = 0;
  return {
    replace(value) {
      revision++;
      setSettings(value);
    },
    async save(patch) {
      const current = ++revision;
      setSettings({ ...getSettings(), ...patch });
      apply();
      try {
        const saved = await api.saveSettings(patch);
        if (current === revision) {
          setSettings(saved);
          apply();
        }
      } catch (error) { onError(error); }
    }
  };
}

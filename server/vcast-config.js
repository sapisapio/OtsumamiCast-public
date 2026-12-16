const { atomicWriteJson, readJsonSafe, afterPrevious } = require('./json-store');

class VcastConfig {
  constructor(configPath, { enabledFromFeature } = {}) {
    this.configPath = configPath;
    this.enabledFromFeature = enabledFromFeature;
    this.config = {
      avatarImage: '',
      blink: { frames: [], interval: 4 },
      mouth: { frames: [], duration: .3, source: 'mic' },
      animation: 'none',
      idleAnimation: 'none',
      animationSpeed: 1.0,
      idleIntensity: 100,
      voiceReaction: false,
      voiceSensitivity: 50,
      voiceThreshold: 50,
      micIntensity: 100,
      micAnimation: 'none',
      micDeviceId: 'default',
      size: 150,
      position: 'bottom-right',
      ...(enabledFromFeature ? {} : { enabled: false }),
      showPoints: true
    };
  }

  async initialize() {
    // ★ P1堅牢化: 破損JSONは退避してからデフォルトを作成する
    const result = await readJsonSafe(this.configPath,
      (loaded) => loaded && typeof loaded === 'object' && !Array.isArray(loaded));
    if (result.corrupt) {
      console.error('[VcastConfig] 設定が破損していたため退避しました（.corrupt-<時刻> を確認してください）');
    }
    if (result.found) {
      const { enabled, ...settings } = result.data;
      this.legacyEnabled = enabled;
      this.config = { ...this.config, ...(this.enabledFromFeature ? settings : result.data) };
      return;
    }
    await this.save();
  }

  getAll() {
    return { ...this.config, enabled: this.enabledFromFeature?.() ?? this.config.enabled, voiceReaction: (!!this.config.micAnimation && this.config.micAnimation !== 'none') || !!this.config.mouth?.frames?.length };
  }

  async update(newConfig) {
    const settings = { ...newConfig };
    if (this.enabledFromFeature) delete settings.enabled;
    this.config = { ...this.config, ...settings };
    await this.save();
  }

  async save() {
    // ★ P1堅牢化: アトミック保存（temp→rename）+ 同時保存の直列化
    this._saveQueue = afterPrevious(this._saveQueue)
      .then(() => atomicWriteJson(this.configPath, this.config));
    return this._saveQueue;
  }
}

module.exports = VcastConfig;

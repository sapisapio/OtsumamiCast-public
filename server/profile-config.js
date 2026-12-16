// server/profile-config.js
// プロフィール設定の管理

const { atomicWriteJson, readJsonSafe, afterPrevious } = require('./json-store');
const FEATURE_NAMES = new Set(['profile','otsumami','stamps','ohinerimaki','vcast','topics','matching','poll','drum']);

class ProfileConfig {
  constructor(configPath) {
    this.configPath = configPath;
    this.config = {
      profile: {
        name: '',
        furigana: '',
        nickname: '',
        favorite: '',
        location: '',
        startYear: '',
        activeTime: '',
        links: [],
        photo: '',
        skin: 'basic',
        freeFormItems: [
          {
            id: 'default-rules',
            title: 'ローカルルール',
            content: ''
          }
        ]
      },
      features: {
        profile: true,
        otsumami: true,
        stamps: true,
        ohinerimaki: false,
        vcast: false
      },
      bannedIps: []
    };
  }

  /**
   * 初期化
   * ★ P1堅牢化: 破損JSONは退避（quarantine）してからデフォルトで作成する。
   * 従来は破損時にメモリ上のデフォルトだけを保持し、以後の保存で
   * 壊れたファイルを上書きしてデータを失う経路があった。
   */
  async initialize() {
    try {
      const result = await readJsonSafe(this.configPath,
        (loaded) => loaded && typeof loaded === 'object' && !Array.isArray(loaded));

      if (result.corrupt) {
        console.error('[ProfileConfig] 設定が破損していたため退避しました（.corrupt-<時刻> を確認してください）');
      }

      if (!result.found) {
        // 存在しない（または破損退避済み）場合はデフォルト設定で作成
        await this.save();
        console.log('[ProfileConfig] デフォルト設定ファイルを作成しました');
        return;
      }

      const loadedConfig = result.data;

      // ★ 古い形式（オブジェクト）を新形式（配列）に変換
      if (loadedConfig.profile && loadedConfig.profile.links) {
        if (!Array.isArray(loadedConfig.profile.links)) {
          console.log('[ProfileConfig] 古いリンク形式を検出 → 空配列に変換');
          loadedConfig.profile.links = [];
        }
      }

      if (loadedConfig.profile) {
        loadedConfig.profile.furigana = loadedConfig.profile.furigana || '';
        loadedConfig.profile.nickname = loadedConfig.profile.nickname || '';
        loadedConfig.profile.favorite = loadedConfig.profile.favorite || '';
        loadedConfig.profile.location = loadedConfig.profile.location || '';
        loadedConfig.profile.startYear = loadedConfig.profile.startYear || '';
        loadedConfig.profile.activeTime = loadedConfig.profile.activeTime || '';
        if (!loadedConfig.profile.skin) {
          loadedConfig.profile.skin = 'basic';
        }

        // 古いextraItemsをfreeFormItemsに変換
        if (loadedConfig.profile.extraItems && !loadedConfig.profile.freeFormItems) {
          console.log('[ProfileConfig] extraItems → freeFormItems に変換');
          loadedConfig.profile.freeFormItems = loadedConfig.profile.extraItems;
          delete loadedConfig.profile.extraItems;
        }

        // freeFormItemsが存在しない場合はデフォルトを設定
        if (!Array.isArray(loadedConfig.profile.freeFormItems)) {
          loadedConfig.profile.freeFormItems = [
            {
              id: 'default-rules',
              title: 'ローカルルール',
              content: loadedConfig.profile.rules || ''
            }
          ];
        }

        // 古いrulesフィールドを削除
        delete loadedConfig.profile.rules;
      }

      if (!Array.isArray(loadedConfig.bannedIps)) {
        loadedConfig.bannedIps = [];
      }

      this.config = loadedConfig;
      console.log('[ProfileConfig] 設定を読み込みました');
    } catch (error) {
      console.error('[ProfileConfig] 初期化エラー:', error);
      // エラー時はデフォルト設定を使用
    }
  }

  /**
   * 設定を取得
   */
  getAll() {
    return this.config;
  }

  async setFeature(key, enabled) {
    if (!FEATURE_NAMES.has(key) || typeof enabled !== 'boolean') throw Error('機能の設定が不正です');
    const { features: previous, vcastToggleUnified: previousVcastToggle } = this.config;
    const next = { ...previous, [key]: enabled };
    const changes = key === 'vcast' ? { features: next, vcastToggleUnified: true } : { features: next };
    try { await this.update(changes); }
    catch (error) {
      if (this.config.features === next) this.config.features = previous;
      if (key === 'vcast' && this.config.features === previous) this.config.vcastToggleUnified = previousVcastToggle;
      throw error;
    }
    return this.config.features;
  }

  isVcastEnabled(legacyEnabled) {
    return this.config.features?.vcast === true && (this.config.vcastToggleUnified === true || legacyEnabled !== false);
  }

  // 旧画面でアバター表示だけをオフにしていた場合も、その表示状態を引き継ぐ。
  async migrateVcastFeature(legacyEnabled) {
    if (this.config.features?.vcast === true && !this.isVcastEnabled(legacyEnabled)) await this.setFeature('vcast', false);
  }

  async migrateTopicFeature(legacyEnabled) {
    const features = this.config.features;
    if (!legacyEnabled || typeof features?.topics === 'boolean') return;
    await this.update({ features: { ...features, topics: true } });
  }

  getPublic() {
    const { profile, features } = this.config;
    return { profile, features };
  }

  getBannedIps() {
    return Array.isArray(this.config.bannedIps) ? this.config.bannedIps : [];
  }

  normalizeIp(ip) {
    if (typeof ip !== 'string') return '';
    const trimmed = ip.trim();
    return trimmed.startsWith('::ffff:') ? trimmed.replace('::ffff:', '') : trimmed;
  }

  isIpBanned(ip) {
    const normalized = this.normalizeIp(ip);
    if (!normalized) return false;
    return this.getBannedIps().includes(normalized);
  }

  async addBannedIp(ip) {
    const normalized = this.normalizeIp(ip);
    if (!normalized) return;
    const list = this.getBannedIps();
    if (!list.includes(normalized)) {
      list.push(normalized);
      this.config.bannedIps = list;
      await this.save();
    }
  }

  async removeBannedIp(ip) {
    const normalized = this.normalizeIp(ip);
    if (!normalized) return;
    const list = this.getBannedIps().filter((item) => item !== normalized);
    this.config.bannedIps = list;
    await this.save();
  }

  /**
   * 設定を更新
   */
  async update(newConfig) {
    this.config = {
      ...this.config,
      ...newConfig
    };
    await this.save();
  }

  /**
   * 設定を保存
   * ★ P1堅牢化: アトミック保存（temp→rename）+ 同時保存の直列化。
   */
  async save() {
    this._saveQueue = afterPrevious(this._saveQueue)
      .then(() => atomicWriteJson(this.configPath, this.config))
      .then(() => {
        console.log('[ProfileConfig] 設定を保存しました');
      })
      .catch((error) => {
        console.error('[ProfileConfig] 保存エラー:', error);
        throw error;
      });
    return this._saveQueue;
  }
}

module.exports = ProfileConfig;

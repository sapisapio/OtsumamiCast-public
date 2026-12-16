const fs = require('fs').promises;
const path = require('path');
const { atomicWriteJson, readJsonSafe, afterPrevious } = require('./json-store');

// おひねりの知らせを残す件数の上限
const MAX_NOTIFICATIONS = 500;
// 送った人の IP を残しておく日数（BAN に使えるよう少しの間だけ持ち、過ぎたら消す）
const IP_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** 件数の上限と、古い知らせの IP を消した一覧を返す。変わったかどうかも返す */
function tidyNotifications(list, now = Date.now()) {
  let changed = list.length > MAX_NOTIFICATIONS;
  const kept = list.slice(-MAX_NOTIFICATIONS).map((item) => {
    if (!item || typeof item !== 'object' || !('ip' in item)) return item;
    const time = Number(item.timestamp);
    if (Number.isFinite(time) && now - time <= IP_KEEP_MS) return item;
    changed = true;
    const { ip, ...rest } = item;
    return rest;
  });
  return { list: kept, changed };
}

class OhinerimakiConfig {
  constructor(configPath, notificationsPath) {
    this.configPath = configPath;
    this.notificationsPath = notificationsPath;
    this.config = {
      links: {
        amazonWishlist: '',
        amazonGiftEmail: '',
        qrImage: ''
      },
      soundVolume: 50
    };
    this.notifications = [];
  }

  async initialize() {
    await this.ensureDirectory();
    await this.loadConfig();
    await this.loadNotifications();
  }

  async ensureDirectory() {
    const dir = path.dirname(this.configPath);
    await fs.mkdir(dir, { recursive: true });
  }

  async loadConfig() {
    // ★ P1堅牢化: 破損JSONは退避してからデフォルトを作成する
    const result = await readJsonSafe(this.configPath,
      (loaded) => loaded && typeof loaded === 'object' && !Array.isArray(loaded));
    if (result.corrupt) {
      console.error('[OhinerimakiConfig] 設定が破損していたため退避しました（.corrupt-<時刻> を確認してください）');
    }
    if (result.found) {
      const loaded = result.data;
      this.config = {
        ...this.config,
        ...loaded,
        links: {
          ...this.config.links,
          ...(loaded.links || {})
        }
      };
      return;
    }
    await this.saveConfig();
  }

  async loadNotifications() {
    // ★ P1堅牢化: 破損JSONは退避してから空配列で作成する
    const result = await readJsonSafe(this.notificationsPath,
      (loaded) => Array.isArray(loaded));
    if (result.corrupt) {
      console.error('[OhinerimakiConfig] 通知履歴が破損していたため退避しました（.corrupt-<時刻> を確認してください）');
    }
    if (result.found) {
      const tidy = tidyNotifications(result.data);
      this.notifications = tidy.list;
      if (tidy.changed) await this.saveNotifications();
      return;
    }
    await this.saveNotifications();
  }

  getConfig() {
    return { ...this.config };
  }

  getNotifications() {
    return [...this.notifications];
  }

  async updateConfig(newConfig) {
    this.config = {
      ...this.config,
      ...newConfig,
      links: {
        ...this.config.links,
        ...(newConfig.links || {})
      }
    };
    await this.saveConfig();
  }

  async addNotification(notification) {
    this.notifications.push(notification);
    // 保存する件数に上限を付け、古い知らせの IP を消す
    this.notifications = tidyNotifications(this.notifications).list;
    await this.saveNotifications();
  }

  async deleteNotification(id) {
    const before = this.notifications.length;
    this.notifications = this.notifications.filter(item => item.id !== id);
    if (this.notifications.length !== before) {
      await this.saveNotifications();
      return true;
    }
    return false;
  }

  async saveConfig() {
    // ★ P1堅牢化: アトミック保存（temp→rename）+ 同時保存の直列化
    this._saveConfigQueue = afterPrevious(this._saveConfigQueue)
      .then(() => atomicWriteJson(this.configPath, this.config))
      .catch((error) => {
        console.error('[OhinerimakiConfig] 設定保存失敗:', error);
        throw error;
      });
    return this._saveConfigQueue;
  }

  async saveNotifications() {
    // ★ P1堅牢化: アトミック保存（temp→rename）+ 同時保存の直列化
    this._saveNotificationsQueue = afterPrevious(this._saveNotificationsQueue)
      .then(() => atomicWriteJson(this.notificationsPath, this.notifications))
      .catch((error) => {
        console.error('[OhinerimakiConfig] 通知保存失敗:', error);
        throw error;
      });
    return this._saveNotificationsQueue;
  }
}

module.exports = OhinerimakiConfig;
module.exports.tidyNotifications = tidyNotifications;

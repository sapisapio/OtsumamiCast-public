const crypto = require('crypto');
const { atomicWriteJson, readJsonSafe, afterPrevious } = require('./json-store');

/**
 * ★ P2: 重複追加検出用のソースURL正規化。
 * Discord attachment URL は ?ex=...&hm=... 等（期限・署名のクエリ）が
 * 投稿ごとに変わるため、pathname のみで同一アセットを判定する。
 */
function normalizeSourceUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    if (!/^https?:$/.test(parsed.protocol)) return null;
    return `${parsed.host}${parsed.pathname}`.toLowerCase();
  } catch (error) {
    return null;
  }
}

function sourceUrlHash(url) {
  const normalized = normalizeSourceUrl(url);
  if (!normalized) return null;
  return crypto.createHash('sha1').update(normalized).digest('hex');
}

class StampManager {
  constructor(stampListPath, stampConfig = null) {
    this.stampListPath = stampListPath;
    this.stampConfig = stampConfig; // StampConfigインスタンス
    this.stampList = { version: 1, stamps: [] };
    // ★ P1性能: 使用履歴の保存をデバウンスするための状態
    this._usageSaveTimer = null;
    this._usageSaving = null;
  }

  normalizeStampUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return '';
    const trimmed = url.trim();
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        const parsed = new URL(trimmed);
        return parsed.pathname || '';
      }
      return trimmed.split('?')[0];
    } catch (error) {
      return trimmed.split('?')[0];
    }
  }

  /**
   * 初期化：stamp-list.jsonを読み込む
   */
  async initialize() {
    await this.load();
    console.log(`✅ スタンプリスト読み込み: ${this.stampList.stamps.length}件`);
  }

  /**
   * stamp-list.jsonを読み込む
   * ★ P1堅牢化: 破損JSONは退避（quarantine）してから空リストで起動する。
   * 従来は破損時にエラーログだけ出してメモリ上の空リストを保持し、
   * 以後の保存で破損ファイル（＝実質全スタンプ定義）を黙って上書きした。
   */
  async load() {
    const result = await readJsonSafe(this.stampListPath,
      (loaded) => loaded && typeof loaded === 'object' && Array.isArray(loaded.stamps));

    if (result.corrupt) {
      console.error('❌ stamp-list.json が破損していたため退避しました（.corrupt-<時刻> を確認してください）');
      // ★ 孤立ファイルGCの安全装置: 破損退避直後はメモリ上のリストが空のため、
      // GC に「全ファイルが孤立」と誤認させないようフラグを立てる
      this.lastLoadCorrupt = true;
    } else {
      this.lastLoadCorrupt = false;
    }

    if (!result.found) {
      this.stampList = { version: 1, stamps: [] };
      await this.save();
      return;
    }

    this.stampList = result.data;
    // 読み込む前に作った一覧キャッシュ・URL索引を使わないようにする
    this._invalidate();
    // 空オブジェクトを除去
    this.stampList.stamps = this.stampList.stamps.filter(s => s && s.id);
    // 文字列カテゴリを配列に移行
    let migrated = false;
    this.stampList.stamps.forEach(s => {
      if (typeof s.category === 'string') {
        s.category = s.category ? [s.category] : [];
        migrated = true;
      } else if (!Array.isArray(s.category)) {
        s.category = [];
        migrated = true;
      }
    });
    if (migrated) {
      await this.save();
    }
  }

  /**
   * stamp-list.jsonに保存
   * ★ P1堅牢化: アトミック保存（temp→rename）+ 同時保存の直列化。
   * 失敗時は throw して呼び出し元に伝える（従来はログのみで握りつぶし、
   * メモリとディスクのズレに気づけなかった）。
   */
  async save() {
    // 保留中のデバウンス保存を打ち消し、ここでの書き込みに統合する
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    // ★ P2性能: save は全変更操作の直後に走るため、ここでキャッシュ/
    // インデックスを無効化するのが最も漏れが少ない（bump version → 次回遅延再構築）
    this._invalidate();
    this._writeQueue = afterPrevious(this._writeQueue)
      .then(() => atomicWriteJson(this.stampListPath, this.stampList))
      .catch((error) => {
        console.error('❌ stamp-list.json保存失敗:', error);
        throw error;
      });
    return this._writeQueue;
  }

  /**
   * スタンプ一覧を取得
   * ★ P2性能: 変更まで同一配列をキャッシュする（1,100件超で毎回
   * filter+spreadコピーを生成していた hot path を節約）。
   */
  getStamps() {
    if (this._stampsCache && this._stampsCacheVersion === this._version) {
      return this._stampsCache;
    }
    this._stampsCache = this.stampList.stamps
      .filter(s => s && s.enabled !== false)
      .map(({ addedIp, sourceUrl, contentHash, sourceUrlHash, stampCastKey, ...stamp }) => stamp);
    this._stampsCacheVersion = this._version;
    return this._stampsCache;
  }

  /** ★ P2: 構造変更（追加/削除/並び替え/読込）時にインデックスと一覧キャッシュを無効化 */
  _invalidate() {
    this._version = (this._version || 0) + 1;
    this._stampsCache = null;
    this._urlIndex = null;
  }

  /** ★ P2: lastUsedAt 等の内容だけの変化は一覧キャッシュのみ無効化（インデックスは不変） */
  _invalidateList() {
    this._stampsCache = null;
    // ブロードキャスト変更検出用: 内容変化も version に反映する
    this._version = (this._version || 0) + 1;
  }

  /** ★ P2: broadcastStampList の変更検出用バージョン（構造・内容変化で単調増加） */
  getBroadcastVersion() {
    return this._version || 0;
  }

  /** ★ P2性能: url(正規化パス) → stamp の O(1) 検索インデックス */
  _getUrlIndex() {
    if (this._urlIndex && this._urlIndexVersion === this._version) return this._urlIndex;
    this._urlIndex = new Map();
    this.stampList.stamps.forEach((stamp) => {
      const key = this.normalizeStampUrl(stamp && stamp.url);
      if (key) this._urlIndex.set(key, stamp);
    });
    this._urlIndexVersion = this._version;
    return this._urlIndex;
  }

  /**
   * ★ P2: 送信されたスタンプURL/ファイル名に対応するスタンプを O(1) で検索。
   * handleStamp の都度 O(N) 全走査（1,100件×spread生成）を置換する。
   * @param {string} rawUrl - filename / /stamps/x.png / 絶対URL
   * @returns {object|null}
   */
  findByUrl(rawUrl) {
    const key = this.normalizeStampUrl(rawUrl);
    if (!key) return null;
    const index = this._getUrlIndex();
    const direct = index.get(key);
    if (direct) return direct;
    // 旧仕様互換: 先頭スラッシュ/ディレクトリ付きの filename（例 'xxx.png'）は
    // /stamps/ 配下として解決する（従来の endsWith 検索の代替）
    if (!key.startsWith('/')) {
      const prefixed = index.get(`/stamps/${key}`);
      if (prefixed) return prefixed;
    }
    return null;
  }

  /**
   * ★ P2: 重複追加検出 — 同じDiscordアセット（host+pathname、クエリの
   * 期限・署名は無視）が既に無いか。
   * @returns {object|null} 既存スタンプ（内部オブジェクト）
   */
  findBySourceUrl(url) {
    const hash = sourceUrlHash(url);
    if (!hash) return null;
    return this.stampList.stamps.find((s) =>
      s && ((typeof s.sourceUrlHash === 'string' && s.sourceUrlHash === hash) ||
           (typeof s.sourceUrl === 'string' && sourceUrlHash(s.sourceUrl) === hash))) || null;
  }

  /**
   * ★ P2: 重複追加検出 — 同一内容（Base64ハッシュ）のローカル追加が
   * 無いか。contentHash は追加時に保存する。
   */
  findByContentHash(hash) {
    if (!hash) return null;
    return this.stampList.stamps.find((s) => s && s.contentHash === hash) || null;
  }

  getStampCount() {
    return this.stampList.stamps.length;
  }

  /** スタンプを追加 */
  async addStamp(stampInfo) {
    // 上限チェック
    const maxCount = this.stampConfig ? this.stampConfig.config.maxStampCount : 100;
    const isUnlimited = maxCount === 0;
    
    if (!isUnlimited && this.stampList.stamps.length >= maxCount) {
      throw new Error(`スタンプ上限（${maxCount}件）に達しています`);
    }

    // ★ P2-D: ID衝突は throw で呼び出し元に伝える（従来は undefined を黙って
    // return しており、呼び出し元は成功扱いでブロードキャストしてしまっていた）。
    // 発番はランダムサフィックス付きで衝突確率は極小だが、起きた場合の状態
    // 不整合を防止する。呼び出し側は catch/finally で孤立ファイルを掃除する。
    const exists = this.stampList.stamps.find(s => s.id === stampInfo.id);
    if (exists) {
      throw new Error(`スタンプIDが重複しています: ${stampInfo.id}`);
    }

    await this.saveNewStamps([this.buildStampEntry(stampInfo)]);
    console.log(`✅ スタンプ追加: ${stampInfo.id}`);
  }

  buildStampEntry(stampInfo) {
    return {
      id: stampInfo.id,
      url: stampInfo.url,
      thumbUrl: stampInfo.thumbUrl || null,
      staticThumbUrl: stampInfo.staticThumbUrl || stampInfo.thumbUrl || null,
      thumbUpdatedAt: stampInfo.thumbUpdatedAt || stampInfo.createdAt || Date.now(),
      label: stampInfo.label || '',
      addedBy: stampInfo.addedBy || 'host',
      enabled: true,
      createdAt: stampInfo.createdAt || Date.now(),
      lastUsedAt: 0,
      sourceUrl: stampInfo.sourceUrl || null,
      // ★ P2: 重複追加検出用ハッシュ（内部のみ、クライアントへは送らない）
      sourceUrlHash: stampInfo.sourceUrlHash || sourceUrlHash(stampInfo.sourceUrl),
      contentHash: stampInfo.contentHash || null,
      category: stampInfo.category || [],
      ...(stampInfo.stampCastKey ? { stampCastKey: stampInfo.stampCastKey } : {})
    };
  }

  async saveNewStamps(entries) {
    this.stampList.stamps.unshift(...entries);
    try {
      await this.save();
    } catch (error) {
      const unsaved = new Set(entries);
      this.stampList.stamps = this.stampList.stamps.filter(stamp => !unsaved.has(stamp));
      this._invalidate();
      throw error;
    }
  }

  getImportedStampCastKeys() {
    return new Set(this.stampList.stamps.map(stamp => stamp.stampCastKey).filter(Boolean));
  }

  // 配信者が確認して行う移行。通常の追加に対する件数上限はそのまま使う。
  async addStampCastBatch(stamps) {
    const ids = new Set(this.stampList.stamps.map(stamp => stamp.id));
    const keys = this.getImportedStampCastKeys();
    for (const stamp of stamps) {
      if (!stamp.stampCastKey || ids.has(stamp.id) || keys.has(stamp.stampCastKey)) {
        throw Error('取り込むスタンプが重複しています');
      }
      ids.add(stamp.id);
      keys.add(stamp.stampCastKey);
    }
    await this.saveNewStamps(stamps.slice().reverse().map(stamp => this.buildStampEntry(stamp)));
  }

  /**
   * スタンプ使用を記録（lastUsedAtを更新）
   * ★ P1性能: 返回はメモリ更新のみ。ディスク保存はデバウンスして
   * スタンプ送信（broadcast）の遅延にしない。
   * ★ P2性能: urlインデックスで O(1) 検索（従来は1,100件の線形走査）。
   */
  updateStampUsage(filename) {
    const stamp = this.findByUrl(filename);

    if (stamp) {
      stamp.lastUsedAt = Date.now();
      // ★ P2: lastUsedAt は getStamps() のキャッシュに含まれるため一覧だけ無効化。
      // URLインデックスは構造不変なので再構築しない（連打時のO(N)再構築を回避）。
      this._invalidateList();
      this.scheduleSave();
      return stamp;
    }

    return null;
  }

  /**
   * 保存をデバウンスする（hot path 用の軽量 save）。
   * save() 本体は従来通り即保存なので、既存の await save 呼び出しの意味は変わらない。
   */
  scheduleSave(delayMs = 500) {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.save().catch((error) => console.error('デバウンス保存失敗:', error));
    }, delayMs);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  // ★ P1: シャットダウン時にデバウンス保留中の保存を確定させる
  flushSave() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    return this.save();
  }

  /**
   * スタンプにカテゴリを追加
   */
  // 戻り値：実際にカテゴリが付いたスタンプの url（履歴と「元に戻す」に使う）
  async addCategoryToStamps(urls, categoryId) {
    let updated = false;
    const changed = [];
    const normalizedTargets = new Set(
      (Array.isArray(urls) ? urls : [urls]).map((url) => this.normalizeStampUrl(url))
    );

    this.stampList.stamps.forEach((stamp) => {
      const normalizedStampUrl = this.normalizeStampUrl(stamp.url);
      if (!normalizedTargets.has(normalizedStampUrl)) return;
      if (stamp) {
        if (!Array.isArray(stamp.category)) {
          stamp.category = [];
        }
        if (!stamp.category.includes(categoryId)) {
          stamp.category.push(categoryId);
          changed.push(stamp.url);
          updated = true;
        }
      }
    });

    if (updated) {
      await this.save();
      console.log(`✅ カテゴリ追加: ${urls.length}件 ← ${categoryId}`);
    }
    return changed;
  }

  /**
   * スタンプからカテゴリを除去
   */
  // 戻り値：実際にカテゴリが外れたスタンプの url
  async removeCategoryFromStamps(urls, categoryId) {
    let updated = false;
    const changed = [];
    const normalizedTargets = new Set(
      (Array.isArray(urls) ? urls : [urls]).map((url) => this.normalizeStampUrl(url))
    );

    this.stampList.stamps.forEach((stamp) => {
      const normalizedStampUrl = this.normalizeStampUrl(stamp.url);
      if (!normalizedTargets.has(normalizedStampUrl)) return;
      if (stamp && Array.isArray(stamp.category)) {
        const before = stamp.category.length;
        stamp.category = stamp.category.filter(c => c !== categoryId);
        if (stamp.category.length !== before) {
          changed.push(stamp.url);
          updated = true;
        }
      }
    });

    if (updated) {
      await this.save();
      console.log(`✅ カテゴリ除去: ${urls.length}件 ← ${categoryId}`);
    }
    return changed;
  }

  /**
   * 全スタンプから特定カテゴリを除去（カテゴリ定義削除時用）
   */
  async removeCategoryFromAllStamps(categoryId) {
    let updated = false;
    const changed = [];

    this.stampList.stamps.forEach((stamp) => {
      if (Array.isArray(stamp.category)) {
        const before = stamp.category.length;
        stamp.category = stamp.category.filter(c => c !== categoryId);
        if (stamp.category.length !== before) {
          changed.push(stamp.url);
          updated = true;
        }
      }
    });

    if (updated) {
      await this.save();
      console.log(`✅ カテゴリ全除去: ${categoryId}`);
    }
    return changed;
  }

  /**
   * スタンプを並び替え
   */
  async reorderStamps(urls) {
    const newOrder = [];
    const remaining = [...this.stampList.stamps];
    const normalizedUrls = (Array.isArray(urls) ? urls : [urls]).map((url) => this.normalizeStampUrl(url));

    // urlsの順番通りに並び替え
    normalizedUrls.forEach((url) => {
      const index = remaining.findIndex((s) => this.normalizeStampUrl(s.url) === url);
      if (index !== -1) {
        newOrder.push(remaining[index]);
        remaining.splice(index, 1);
      }
    });

    // 残りを追加
    newOrder.push(...remaining);

    this.stampList.stamps = newOrder;
    await this.save();
    console.log(`✅ スタンプ並び替え完了`);
  }

  /**
   * スタンプを削除
   */
  async deleteStamps(urls) {
    const before = this.stampList.stamps.length;
    const normalizedTargets = new Set(
      (Array.isArray(urls) ? urls : [urls]).map((url) => this.normalizeStampUrl(url))
    );

    this.stampList.stamps = this.stampList.stamps.filter(s => 
      !normalizedTargets.has(this.normalizeStampUrl(s.url))
    );

    const deleted = before - this.stampList.stamps.length;

    if (deleted > 0) {
      await this.save();
      console.log(`✅ スタンプ削除: ${deleted}件`);
    }

    return deleted;
  }

  async touchThumbnailUpdatedAtByUrls(urls, updatedAt = Date.now()) {
    const normalizedTargets = new Set(
      (Array.isArray(urls) ? urls : [urls]).map((url) => this.normalizeStampUrl(url))
    );
    let updated = 0;

    this.stampList.stamps.forEach((stamp) => {
      if (!normalizedTargets.has(this.normalizeStampUrl(stamp.url))) return;
      stamp.thumbUpdatedAt = updatedAt;
      updated += 1;
    });

    if (updated > 0) {
      await this.save();
    }

    return updated;
  }

  async touchThumbnailUpdatedAtByIds(stampIds, updatedAt = Date.now()) {
    const targetIds = new Set(Array.isArray(stampIds) ? stampIds : [stampIds]);
    let updated = 0;

    this.stampList.stamps.forEach((stamp) => {
      if (!targetIds.has(stamp.id)) return;
      stamp.thumbUpdatedAt = updatedAt;
      updated += 1;
    });

    if (updated > 0) {
      await this.save();
    }

    return updated;
  }

  async updateThumbnailUrlsByIds(thumbsById = {}) {
    let updated = 0;

    this.stampList.stamps.forEach((stamp) => {
      if (!stamp || !stamp.id) return;
      const next = thumbsById[stamp.id];
      if (!next) return;

      if (typeof next === 'string') {
        stamp.thumbUrl = next;
        updated += 1;
        return;
      }

      if (next.thumbUrl) {
        stamp.thumbUrl = next.thumbUrl;
      }
      if (next.staticThumbUrl) {
        stamp.staticThumbUrl = next.staticThumbUrl;
      }
      updated += 1;
    });

    if (updated > 0) {
      await this.save();
    }

    return updated;
  }

  /**
   * スタンプのラウドネス（LUFS）を更新
   * @param {object} loudnessById - { [stampId]: lufs }
   */
  async updateLoudnessByIds(loudnessById = {}) {
    let updated = 0;

    this.stampList.stamps.forEach((stamp) => {
      if (!stamp || !stamp.id) return;
      const lufs = loudnessById[stamp.id];
      if (typeof lufs !== 'number' || !Number.isFinite(lufs)) return;
      stamp.loudnessLufs = lufs;
      updated += 1;
    });

    if (updated > 0) {
      await this.save();
    }

    return updated;
  }

  /**
   * スタンプIDから情報を取得
   */
  getStampById(stampId) {
    return this.stampList.stamps.find(s => s.id === stampId);
  }

  /**
   * ★ P1: 孤立ファイルGC用。stamp-list.json が現在参照している
   * ファイル名の集合を返す（enabled/disabled 問わず参照されていれば生存扱い）。
   * @returns {{files: Set<string>, thumbUrls: Set<string>, thumbBases: Set<string>}}
   */
  getKnownFileSet() {
    const files = new Set();
    const thumbUrls = new Set();
    const thumbBases = new Set();
    this.stampList.stamps.forEach((stamp) => {
      if (!stamp) return;
      if (typeof stamp.url === 'string' && stamp.url) {
        files.add(stamp.url.split('/').pop().split('?')[0]);
      }
      let hasThumbRef = false;
      for (const key of ['thumbUrl', 'staticThumbUrl']) {
        const value = stamp[key];
        if (typeof value === 'string' && value) {
          thumbUrls.add(value.split('/').pop().split('?')[0]);
          hasThumbRef = true;
        }
      }
      if (hasThumbRef && stamp.id) thumbBases.add(stamp.id);
    });
    return { files, thumbUrls, thumbBases };
  }
}

module.exports = StampManager;

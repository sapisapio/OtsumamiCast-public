/**
 * OtsumamiCast - スタンプ設定管理
 * 
 * ホストが設定可能な項目：
 * - ファイルサイズ上限（1MB～50MB）
 * - 最大スタンプ数（100～1000 or 無制限）
 * - リスナーの5分間のスタンプ追加上限（1～100 or 無制限）
 * - リスナーのスタンプ追加権限（3段階）
 * - 許可するDiscordサーバーID
 */

const crypto = require('crypto');

// 1ページの件数の選択肢（0 = 分けない）
const PAGE_SIZES = [30, 50, 100, 0];
const LISTENER_CATEGORY_PERMISSIONS = ['none', 'create', 'both'];
const MAX_CATEGORIES = 30;
const MAX_CATEGORY_NAME = 10;

// カテゴリの名前：前後の空白と制御文字・見えない文字を取り、10文字（絵文字も1文字）まで
function normalizeCategoryName(label) {
  if (typeof label !== 'string') throw new Error('カテゴリの名前を入れてください');
  const name = label.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').trim();
  if (!name) throw new Error('カテゴリの名前を入れてください');
  if ([...name].length > MAX_CATEGORY_NAME) throw new Error(`カテゴリの名前は${MAX_CATEGORY_NAME}文字までです`);
  return name;
}
const { atomicWriteJson, readJsonSafe, afterPrevious } = require('./json-store');

/**
 * ★ P2: パスワード比較をタイミングセーフにする。
 * 長さが違うと timingSafeEqual が throw するため、両者を SHA-256 して
 * 固定長ダイジェスト同士を比較する（長さ情報も漏らさない）。
 * @param {string|null|undefined} provided - 送信者から届いた値
 * @param {string|null|undefined} required - 設定されている値
 * @returns {boolean} 一致すれば true（required が無効値なら false）
 */
function safeComparePasswords(provided, required) {
  if (typeof required !== 'string' || required.length === 0) return false;
  if (typeof provided !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(required).digest();
  return crypto.timingSafeEqual(a, b);
}

class StampConfig {
  constructor(configPath) {
    this.configPath = configPath;
    this.config = this.getDefaultConfig();
  }

  /**
   * デフォルト設定を取得
   */
  getDefaultConfig() {
    return {
      version: 1,
      
      // ファイルサイズ制限（MB）
      maxFileSize: 5,
      
      // 最大スタンプ数（0 = 無制限）
      maxStampCount: 100,

      // リスナーの5分間のスタンプ追加上限（0 = 無制限）
      maxStampAddsPer5Min: 5,

      // ★ P1: スタンプ中継の全体レート上限（1分間、0 = 無制限）。
      // 多人数の同時連打でホストのオーバーレイが埋まるのを防ぐ。
      maxStampBroadcastsPerMinute: 120,
      
      // リスナーのスタンプ追加権限
      // 'host-only' | 'discord-only' | 'discord-and-other'
      listenerAddPermission: 'host-only',
      
      // 動画スタンプ音量設定
      videoVolume: 50, // 0-100
      muteVideo: false,

      // 動画スタンプの音量均一化（ファイルごとの loudness を自動測定してゲイン補正）
      videoStampNormalize: false,

      // 均一化の計測方式: 'realtime' = 再生中に実測 / 'ffmpeg' = ffmpeg計測値(未計測時は実測)
      videoStampNormalizeMode: 'realtime',

      // 動画スタンプ連打防止（再生中の新しい動画スタンプを無視）
      videoStampAntiSpam: false,

      // 連打防止ON中の挙動: 'ignore' = 再生中は新しい動画を無視 / 'replace' = 再生中動画を停止して最新を再生
      videoStampAntiSpamMode: 'ignore',

      // ★ P2-J: 動画スタンプを表示時間ではなく動画長に合わせて最後まで再生する
      //（false = 従来どおり表示時間で消す）
      stampVideoPlayToEnd: false,
      
      // スタンプ表示時間（秒）
      stampDuration: 3, // 1-10秒

      // スタンプ規定サイズ（px）
      stampBaseSize: 220, // 120-480px

      // 一覧サムネイルを静止画のみ表示（負荷軽減）
      staticThumbnailPreview: false,

      // サムネイルにマウスを合わせたとき拡大表示（ホスト）
      thumbnailHoverZoom: false,
      
      // 着信音設定
      stampSound: 'sound1', // 'sound1', 'sound2', 'sound3', 'sound4', 'random'
      stampSoundVolume: 50, // 0-100
      
      // 許可するDiscordサーバーID（複数可）
      allowedDiscordServerIds: [],
      
      // Discordサーバーのパスワード保護
      discordServerPasswords: {}, // { serverId: 'password', ... }
      // グローバルDiscordパスワード
      discordPassword: null,
      
      // その他の設定
      createdAt: Date.now(),
      updatedAt: Date.now(),

      // スタンプ一覧の1ページの件数（0 = 分けない）。配信者が決め、リスナー全員に効く
      stampListPageSize: 30,
      // リスナーのカテゴリ操作：'none'（許可しない）| 'create'（作成だけ）| 'both'（作成と削除）
      listenerCategoryPermission: 'none',

      // カテゴリ一覧
      categories: [
        { id: 'joy',   label: '😆喜' },
        { id: 'anger', label: '💢怒' },
        { id: 'sad',   label: '😢哀' },
        { id: 'fun',   label: '😎楽' },
        { id: 'other', label: '📢他' }
      ]
    };
  }

  /**
   * ★ P1堅牢化: 読み込んだ設定を安全な型・範囲へ正規化する。
   * 型崩れ（例: save-all 経由で入った maxStampCount:"unlimited" 文字列）を
   * この段階で是正し、以後の数値比較・保存が正しく動くようにする。
   * throw せず、妥当な値へクランプ/変換する（壊れた設定でも起動は継続させる）。
   */
  normalizeConfig(loaded) {
    const defaults = this.getDefaultConfig();
    const config = { ...defaults, ...loaded };

    const clampInt = (value, min, max, fallback) => {
      const num = parseInt(value, 10);
      if (!Number.isFinite(num)) return fallback;
      return Math.min(max, Math.max(min, num));
    };
    const oneOf = (value, options, fallback) => (options.includes(value) ? value : fallback);

    config.maxFileSize = clampInt(config.maxFileSize, 1, 50, defaults.maxFileSize);
    // UIが 'unlimited' を保存経路に流す历史があるため 0（無制限）へ変換
    config.maxStampCount = config.maxStampCount === 'unlimited'
      ? 0
      : clampInt(config.maxStampCount, 0, 100000, defaults.maxStampCount);
    config.maxStampAddsPer5Min = clampInt(config.maxStampAddsPer5Min, 0, 100, defaults.maxStampAddsPer5Min);
    // -1 = 表示停止（UIスライダー0）/ 0 = 無制限（既存の互換表現）/ 1-10000 = 1分あたり回数
    config.maxStampBroadcastsPerMinute = clampInt(config.maxStampBroadcastsPerMinute, -1, 10000, defaults.maxStampBroadcastsPerMinute);
    config.listenerAddPermission = oneOf(config.listenerAddPermission,
      ['host-only', 'discord-only', 'discord-and-other'], defaults.listenerAddPermission);

    config.videoVolume = clampInt(config.videoVolume, 0, 100, defaults.videoVolume);
    config.muteVideo = !!config.muteVideo;
    config.videoStampNormalize = !!config.videoStampNormalize;
    config.videoStampNormalizeMode = oneOf(config.videoStampNormalizeMode, ['realtime', 'ffmpeg'], defaults.videoStampNormalizeMode);
    config.videoStampAntiSpam = !!config.videoStampAntiSpam;
    config.videoStampAntiSpamMode = oneOf(config.videoStampAntiSpamMode, ['ignore', 'replace'], defaults.videoStampAntiSpamMode);
    config.stampVideoPlayToEnd = !!config.stampVideoPlayToEnd;

    config.stampDuration = clampInt(config.stampDuration, 1, 10, defaults.stampDuration);
    config.stampBaseSize = clampInt(config.stampBaseSize, 120, 480, defaults.stampBaseSize);
    config.stampSound = oneOf(config.stampSound, ['sound1', 'sound2', 'sound3', 'sound4', 'random'], defaults.stampSound);
    config.stampSoundVolume = clampInt(config.stampSoundVolume, 0, 100, defaults.stampSoundVolume);

    config.staticThumbnailPreview = !!config.staticThumbnailPreview;
    config.thumbnailHoverZoom = !!config.thumbnailHoverZoom;
    config.stampListPageSize = PAGE_SIZES.includes(Number(config.stampListPageSize))
      ? Number(config.stampListPageSize) : defaults.stampListPageSize;
    config.listenerCategoryPermission = oneOf(config.listenerCategoryPermission,
      LISTENER_CATEGORY_PERMISSIONS, defaults.listenerCategoryPermission);

    if (!Array.isArray(config.allowedDiscordServerIds)) config.allowedDiscordServerIds = [];
    if (!config.discordServerPasswords || typeof config.discordServerPasswords !== 'object') config.discordServerPasswords = {};
    if (config.discordPassword !== null && typeof config.discordPassword !== 'string') config.discordPassword = null;
    if (config.discordPassword === '') delete config.discordPassword;
    if (!Array.isArray(config.categories)) config.categories = defaults.categories;

    return config;
  }

  /**
   * ★ P1堅牢化: save-all API 用の一括更新。
   * 未知キーを無視し、既知キーは型・範囲を検証してから一度だけ保存する。
   * （従来は routes.js が無検証でそのまま代入し、maxStampCount:"unlimited"
   *   のような型崩れが実データに入ってしまった）
   * @returns {Promise<object>} 更新後の全設定
   */
  async applySaveAllFields(fields) {
    if (!fields || typeof fields !== 'object') {
      throw new Error('設定データが不正です');
    }
    const config = this.config;
    const intRange = (value, min, max, label) => {
      const num = parseInt(value, 10);
      if (!Number.isInteger(num) || num < min || num > max) {
        throw new Error(`${label}は${min}～${max}の範囲で設定してください`);
      }
      return num;
    };

    if (fields.maxFileSize !== undefined) {
      config.maxFileSize = intRange(fields.maxFileSize, 1, 50, 'ファイルサイズ');
    }
    if (fields.maxStampCount !== undefined) {
      // UIスライダーは 100〜1000 の任意値と 'unlimited' を送ってくる
      config.maxStampCount = fields.maxStampCount === 'unlimited'
        ? 0
        : intRange(fields.maxStampCount, 0, 100000, '最大スタンプ数');
    }
    if (fields.maxStampAddsPer5Min !== undefined) {
      const limit = fields.maxStampAddsPer5Min === 'unlimited' ? 0 : parseInt(fields.maxStampAddsPer5Min, 10);
      if (!Number.isInteger(limit) || limit < 0 || limit > 100) {
        throw new Error('5分間のスタンプ追加上限は1～100、または無制限で設定してください');
      }
      config.maxStampAddsPer5Min = limit;
    }
    if (fields.maxStampBroadcastsPerMinute !== undefined) {
      // スタンプ中継の全体レート上限（0 = 無制限 / -1 = 表示停止 / 1-10000 = 回数）
      const limit = fields.maxStampBroadcastsPerMinute === 'unlimited' ? 0 : parseInt(fields.maxStampBroadcastsPerMinute, 10);
      if (!Number.isInteger(limit) || limit < -1 || limit > 10000) {
        throw new Error('スタンプ中継レートの上限は-1（表示停止）〜10000、または無制限で設定してください');
      }
      config.maxStampBroadcastsPerMinute = limit;
    }
    if (fields.discordPassword !== undefined) {
      config.discordPassword = fields.discordPassword ? String(fields.discordPassword) : null;
    }
    if (fields.videoVolume !== undefined) {
      config.videoVolume = intRange(fields.videoVolume, 0, 100, '動画スタンプ音量');
    }
    if (fields.muteVideo !== undefined) config.muteVideo = !!fields.muteVideo;
    if (fields.videoStampNormalize !== undefined) config.videoStampNormalize = !!fields.videoStampNormalize;
    if (fields.videoStampNormalizeMode !== undefined) {
      if (!['realtime', 'ffmpeg'].includes(fields.videoStampNormalizeMode)) {
        throw new Error('均一化の計測方式はrealtimeまたはffmpegで設定してください');
      }
      config.videoStampNormalizeMode = fields.videoStampNormalizeMode;
    }
    if (fields.stampDuration !== undefined) {
      config.stampDuration = intRange(fields.stampDuration, 1, 10, 'スタンプ表示時間');
    }
    if (fields.stampBaseSize !== undefined) {
      config.stampBaseSize = intRange(fields.stampBaseSize, 120, 480, 'スタンプ規定サイズ');
    }
    if (fields.stampSound !== undefined) {
      if (!['sound1', 'sound2', 'sound3', 'sound4', 'random'].includes(fields.stampSound)) {
        throw new Error('着信音の設定が不正です');
      }
      config.stampSound = fields.stampSound;
    }
    if (fields.stampSoundVolume !== undefined) {
      config.stampSoundVolume = intRange(fields.stampSoundVolume, 0, 100, '着信音音量');
    }
    if (fields.staticThumbnailPreview !== undefined) config.staticThumbnailPreview = !!fields.staticThumbnailPreview;
    if (fields.thumbnailHoverZoom !== undefined) config.thumbnailHoverZoom = !!fields.thumbnailHoverZoom;
    if (fields.videoStampAntiSpam !== undefined) config.videoStampAntiSpam = !!fields.videoStampAntiSpam;
    if (fields.videoStampAntiSpamMode !== undefined) {
      if (!['ignore', 'replace'].includes(fields.videoStampAntiSpamMode)) {
        throw new Error('連打防止の挙動はignoreまたはreplaceで設定してください');
      }
      config.videoStampAntiSpamMode = fields.videoStampAntiSpamMode;
    }
    if (fields.stampVideoPlayToEnd !== undefined) config.stampVideoPlayToEnd = !!fields.stampVideoPlayToEnd;
    if (fields.stampListPageSize !== undefined) {
      if (!PAGE_SIZES.includes(Number(fields.stampListPageSize))) throw new Error('1ページの件数は 30・50・100・分けない のどれかです');
      config.stampListPageSize = Number(fields.stampListPageSize);
    }
    if (fields.listenerCategoryPermission !== undefined) {
      if (!LISTENER_CATEGORY_PERMISSIONS.includes(fields.listenerCategoryPermission)) throw new Error('リスナーのカテゴリ操作の設定が不正です');
      config.listenerCategoryPermission = fields.listenerCategoryPermission;
    }

    await this.save();
    return this.getAll();
  }

  /**
   * 初期化：設定ファイルを読み込む
   */
  async initialize() {
    try {
      // ★ P1堅牢化: 破損JSONは退避（quarantine）してからデフォルトを作成する。
      // 従来は破損時もメモリ上のデフォルトで保存を続け、次回起動で
      // ユーザー設定が黙って上書き消失する経路があった。
      const result = await readJsonSafe(this.configPath,
        (loaded) => loaded && typeof loaded === 'object' && !Array.isArray(loaded));

      if (result.found) {
        this.config = this.normalizeConfig(result.data);
        console.log('✅ スタンプ設定を読み込みました');
        return;
      }

      // ファイル無し or 破損退避済み → デフォルト設定で作成
      this.config = this.getDefaultConfig();
      await this.save();
      if (result.corrupt) {
        console.error('❌ スタンプ設定が破損していたため退避し、デフォルト設定で作成しました');
      } else {
        console.log('✅ スタンプ設定ファイルを新規作成しました');
      }
    } catch (error) {
      console.error('❌ スタンプ設定読み込み失敗:', error);
      this.config = this.getDefaultConfig();
    }
  }

  /**
   * 設定を保存
   * ★ P1堅牢化: アトミック保存（temp→rename）+ 同時保存の直列化。
   */
  async save() {
    this._saveQueue = afterPrevious(this._saveQueue)
      .then(async () => {
        this.config.updatedAt = Date.now();
        await atomicWriteJson(this.configPath, this.config);
        // ★ ④: 保存成功時にのみ変更フックを発火。index.js が WS 配信を配線する。
        // 全変更経路（save-all / 個別POST / カテゴリ定義 / 権限設定…）の単一
        // チョークポイントなので、ここでの通知で全てをカバーする。
        // フック内の例外で保存結果を壊さないこと。
        if (typeof this.onChange === 'function') {
          try { this.onChange(); } catch (e) { console.error('[STAMP-CONFIG] onChange 失敗（保存は成功済み）:', e); }
        }
        console.log('✅ スタンプ設定を保存しました');
      })
      .catch((error) => {
        console.error('❌ スタンプ設定保存失敗:', error);
        throw error;
      });
    return this._saveQueue;
  }

  /**
   * 全設定を取得
   */
  getAll() {
    return { ...this.config };
  }

  /**
   * ファイルサイズ上限を設定（MB）
   * @param {number} sizeMB - 1～50
   */
  async setMaxFileSize(sizeMB) {
    if (sizeMB < 1 || sizeMB > 50) {
      throw new Error('ファイルサイズは1～50MBの範囲で設定してください');
    }
    this.config.maxFileSize = sizeMB;
    await this.save();
  }

  /**
   * 最大スタンプ数を設定
   * @param {number|string} count - 100, 200, 300, 500, 1000, or 'unlimited'
   */
  async setMaxStampCount(count) {
    const validValues = [100, 200, 300, 500, 1000, 0]; // 0 = 無制限
    const numCount = count === 'unlimited' ? 0 : parseInt(count, 10);
    
    if (!validValues.includes(numCount)) {
      throw new Error('最大スタンプ数は100, 200, 300, 500, 1000, または無制限で設定してください');
    }
    
    this.config.maxStampCount = numCount;
    await this.save();
  }

  /**
   * リスナーの5分間のスタンプ追加上限を設定
   * @param {number|string} count - 1～100, or 'unlimited' (0)
   */
  async setMaxStampAddsPer5Min(count) {
    const numCount = count === 'unlimited' ? 0 : parseInt(count, 10);

    if (!Number.isInteger(numCount) || numCount < 0 || numCount > 100) {
      throw new Error('5分間のスタンプ追加上限は1～100、または無制限で設定してください');
    }

    this.config.maxStampAddsPer5Min = numCount;
    await this.save();
  }

  /**
   * リスナーのスタンプ追加権限を設定
   * @param {string} permission - 'host-only' | 'discord-only' | 'discord-and-other'
   */
  async setListenerAddPermission(permission) {
    const validPermissions = ['host-only', 'discord-only', 'discord-and-other'];
    
    if (!validPermissions.includes(permission)) {
      throw new Error('権限設定が不正です');
    }
    
    this.config.listenerAddPermission = permission;
    await this.save();
  }

  /**
   * 許可するDiscordサーバーIDを追加
   * @param {string} serverId - DiscordサーバーID
   * @param {string} password - パスワード（オプション）
   */
  async addAllowedDiscordServer(serverId, password = null) {
    if (!serverId || typeof serverId !== 'string') {
      throw new Error('サーバーIDが不正です');
    }
    
    // 既に存在する場合はスキップ
    if (!this.config.allowedDiscordServerIds.includes(serverId)) {
      this.config.allowedDiscordServerIds.push(serverId);
    }
    
    // パスワード設定
    if (password) {
      this.config.discordServerPasswords[serverId] = password;
    }
    
    await this.save();
  }

  /**
   * 許可するDiscordサーバーIDを削除
   * @param {string} serverId - DiscordサーバーID
   */
  async removeAllowedDiscordServer(serverId) {
    this.config.allowedDiscordServerIds = this.config.allowedDiscordServerIds.filter(
      id => id !== serverId
    );
    
    // パスワードも削除
    delete this.config.discordServerPasswords[serverId];
    
    await this.save();
  }

  /**
   * Discordパスワードを設定
   * @param {string} password - パスワード（オプション）
   */
  async setDiscordPassword(password = null) {
    // グローバルなDiscordパスワードを設定
    if (password) {
      this.config.discordPassword = password;
    } else {
      delete this.config.discordPassword;
    }
    await this.save();
  }

  /**
   * Discordサーバーが許可されているか確認
   * @param {string} serverId - DiscordサーバーID
   * @param {string} password - パスワード（オプション）
   * @returns {boolean}
   */
  isDiscordServerAllowed(serverId, password = null) {
    // ホストのみ設定の場合は許可しない
    if (this.config.listenerAddPermission === 'host-only') {
      return false;
    }
    
    if (this.config.allowedDiscordServerIds.length === 0) {
      return true;
    }

    // サーバーIDが許可リストに含まれているか確認
    if (!this.config.allowedDiscordServerIds.includes(serverId)) {
      return false;
    }
    
    // パスワード保護がある場合は確認（★ P2: タイミングセーフ比較）
    const requiredPassword = this.config.discordServerPasswords[serverId];
    if (requiredPassword && !safeComparePasswords(password, requiredPassword)) {
      return false;
    }
    
    return true;
  }

  /**
   * リスナーがスタンプを追加できるか確認
   * @param {string} sourceType - 'discord' | 'imgur' | 'other'
   * @param {string} serverId - DiscordサーバーID（sourceTypeが'discord'の場合）
   * @param {string} password - パスワード（オプション）
   * @returns {boolean}
   */
  canListenerAddStamp(sourceType, serverId = null, password = null) {
    const permission = this.config.listenerAddPermission;
    
    // ホストのみ設定
    if (permission === 'host-only') {
      return false;
    }

    // ★ P2: グローバルDiscordパスワードはタイミングセーフ比較
    // （従来は `!!discordPassword && 一致` で、未設定時は通過する動作は維持）
    if (this.config.discordPassword && !safeComparePasswords(password, this.config.discordPassword)) {
      return false;
    }
    
    // Discordのみ許可
    if (permission === 'discord-only') {
      if (sourceType !== 'discord') {
        return false;
      }
      // Discordサーバーの確認
      return this.isDiscordServerAllowed(serverId, password);
    }
    
    // Discord + その他を許可
    if (permission === 'discord-and-other') {
      if (sourceType === 'discord') {
        // Discordの場合はサーバーID確認
        return this.isDiscordServerAllowed(serverId, password);
      }
      // その他のURLは許可
      return true;
    }
    
    return false;
  }

  /**
   * スタンプ数が上限に達しているか確認
   * @param {number} currentCount - 現在のスタンプ数
   * @returns {boolean}
   */
  isStampCountLimitReached(currentCount) {
    const maxCount = this.config.maxStampCount;
    
    // 無制限の場合
    if (maxCount === 0) {
      return false;
    }
    
    return currentCount >= maxCount;
  }

  /**
   * ファイルサイズが制限内か確認（バイト数）
   * @param {number} fileSizeBytes - ファイルサイズ（バイト）
   * @returns {boolean}
   */
  isFileSizeValid(fileSizeBytes) {
    const maxSizeBytes = this.config.maxFileSize * 1024 * 1024;
    return fileSizeBytes <= maxSizeBytes;
  }

  getCategories() {
    return Array.isArray(this.config.categories) ? this.config.categories : [];
  }

  /**
   * カテゴリを作る。名前は10文字まで・全部で30個まで・同じ名前は不可。
   * id を省くと自動で付ける（画面からは名前だけで作る）。
   * index を渡すとその位置に入れる（「元に戻す」で消したカテゴリを戻すとき）。
   * restoring のときは、元からあった長い名前や30個超えも、そのまま戻す。
   * @returns {{id: string, label: string}}
   */
  async addCategory(id, label, { index = null, restoring = false } = {}) {
    if (!Array.isArray(this.config.categories)) {
      this.config.categories = [];
    }
    if (id === undefined || id === null || id === '') {
      do { id = 'c' + crypto.randomBytes(4).toString('hex'); } while (this.config.categories.some(c => c.id === id));
    }
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(id) || ['all', '__proto__', 'constructor', 'prototype'].includes(id)) {
      throw new Error('カテゴリIDが不正です');
    }
    const name = restoring ? String(label || '') : normalizeCategoryName(label);
    if (!name || name.length > 80) throw new Error('カテゴリの名前が不正です');
    if (!restoring && this.config.categories.length >= MAX_CATEGORIES) {
      throw new Error(`カテゴリは${MAX_CATEGORIES}個までです`);
    }
    if (this.config.categories.some(c => c.id === id)) {
      throw new Error('同じIDのカテゴリが既に存在します');
    }
    if (!restoring && this.config.categories.some(c => c.label === name)) {
      throw new Error('同じ名前のカテゴリがあります');
    }
    const entry = { id, label: name };
    if (Number.isInteger(index) && index >= 0 && index < this.config.categories.length) this.config.categories.splice(index, 0, entry);
    else this.config.categories.push(entry);
    await this.save();
    return entry;
  }

  // 移行で持ち込むタグは元の名前を維持し、同名のカテゴリがあれば再利用する。
  async importStampCastCategories(labels) {
    const categories = this.getCategories();
    const ids = new Map(categories.map(category => [category.label, category.id]));
    const used = new Set(categories.map(category => category.id));
    const added = [];
    for (const label of labels) {
      if (ids.has(label)) continue;
      let id;
      do { id = 'c' + crypto.randomBytes(4).toString('hex'); } while (used.has(id));
      used.add(id);
      ids.set(label, id);
      added.push({ id, label });
    }
    if (!added.length) return { ids, added: 0 };
    this.config.categories = [...categories, ...added];
    try {
      await this.save();
    } catch (error) {
      const unsaved = new Set(added);
      this.config.categories = this.getCategories().filter(category => !unsaved.has(category));
      throw error;
    }
    return { ids, added: added.length };
  }

  // 名前を変える（10文字まで・同じ名前は不可）。戻り値は変える前の名前
  async renameCategory(id, label, { restoring = false } = {}) {
    const category = this.getCategories().find(c => c.id === id);
    if (!category) throw new Error('カテゴリが見つかりません');
    const name = restoring ? String(label || '') : normalizeCategoryName(label);
    if (!name || name.length > 80) throw new Error('カテゴリの名前が不正です');
    if (!restoring && this.getCategories().some(c => c.id !== id && c.label === name)) throw new Error('同じ名前のカテゴリがあります');
    const before = category.label;
    category.label = name;
    await this.save();
    return before;
  }

  // 消す。戻り値は消したカテゴリと、もとの位置（「元に戻す」で使う）
  async deleteCategory(id) {
    if (!Array.isArray(this.config.categories)) return null;
    const index = this.config.categories.findIndex(c => c.id === id);
    if (index === -1) return null;
    const [removed] = this.config.categories.splice(index, 1);
    await this.save();
    return { ...removed, index };
  }
}

module.exports = StampConfig;
module.exports.PAGE_SIZES = PAGE_SIZES;
module.exports.LISTENER_CATEGORY_PERMISSIONS = LISTENER_CATEGORY_PERMISSIONS;
module.exports.MAX_CATEGORIES = MAX_CATEGORIES;
module.exports.MAX_CATEGORY_NAME = MAX_CATEGORY_NAME;
module.exports.normalizeCategoryName = normalizeCategoryName;

const sharp = require('sharp');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
// ★ P0多層防御: ダウンロードのシンクでもDiscord CDNホストを再検証する
const URLValidator = require('./url-validator');
const STAMP_ID_PATTERN = /^s_\d+(_[0-9a-f]{6})?$/i;

// 同一ミリ秒の連続追加でも衝突しないスタンプIDを発番する
function generateStampId() {
  return `s_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

// 動画の下ごしらえの担い手。アプリでは見えない画面（windows/media-worker.js）を使い、ffmpeg は要らない。
// 無いとき（テストや、サーバーだけを動かすとき）は、入っていれば ffmpeg を使う
let mediaBackend = null;

function mediaTool(name) {
  const filename = process.platform === 'win32' ? name + '.exe' : name;
  const bundled = path.join(__dirname, '..', 'ffmpeg-bin', filename);
  return fsSync.existsSync(bundled) ? bundled : name;
}

// ★ M4対策 (2026-10-27): 外部起動するメディア処理すべてに上限時間を設ける。
// 攻撃者細工の動画は ffprobe/ffmpeg を無限にハングさせ得る。特にスタンプ追加は
// serializeStampAdd の直列キューで並列処理されていないため、1件のハングが
// _stampAddQueue を恒久停止させスタンプ追加機能全体を止めていた (audit M4)。
// テスト用オーバーライド: OTS_<CATEGORY>_TIMEOUT_MS（1秒〜15分の整数のみ有効）。
const MEDIA_TIMEOUTS = {
  thumbnail: 60000,   // 動画サムネイル生成（GIF 2秒抽出 / 静止1フレーム）
  probe: 20000,       // ffprobe メタデータ読み取り
  loudnorm: 180000,   // ラウドネス全ファイル計測（maxFileSize 50MB 相当を想定）
  download: 15000     // ダウンロードのソケット不動作（slow-loris）検知
};
function mediaTimeoutMs(category) {
  const env = Number(process.env['OTS_' + category.toUpperCase() + '_TIMEOUT_MS']);
  if (Number.isInteger(env) && env >= 1000 && env <= 900000) return env;
  return MEDIA_TIMEOUTS[category] || MEDIA_TIMEOUTS.thumbnail;
}

/**
 * タイムアウト付き spawn。制限時間を超えたら子プロセスを kill し、
 * state.timedOut に印を残す。close の reject/error 判定は呼び出し側で
 * state.timedOut を先に参照すること（ハング切断後のコードを正常扱いしない）。
 */
function spawnGuarded(command, args, timeoutMs) {
  const child = spawn(command, args, { windowsHide: true });
  const state = { timedOut: false, timeoutMs };
  const timer = setTimeout(() => {
    state.timedOut = true;
    try { child.kill(); } catch (error) { /* 既に終了済みなら無視 */ }
  }, timeoutMs);
  const clear = () => clearTimeout(timer);
  child.once('close', clear);
  child.once('error', clear);
  return { child, state };
}

class StampHandler {
  constructor(stampDir, options = {}) {
    this.stampDir = stampDir;
    this.thumbDir = path.join(stampDir, 'thumbs');
    this.thumbSize = Number(options.thumbSize) || 64;
    console.log(`[STAMP-HANDLER] スタンプディレクトリ: ${this.stampDir}`);
    console.log(`[STAMP-HANDLER] サムネイルディレクトリ: ${this.thumbDir}`);
  }

  /**
   * 初期化：ディレクトリ作成
   */
  async initialize() {
    try {
      console.log(`[STAMP-HANDLER] ディレクトリを作成中...`);
      await fs.mkdir(this.stampDir, { recursive: true });
      await fs.mkdir(this.thumbDir, { recursive: true });
      console.log('✅ スタンプディレクトリを初期化しました');
    } catch (error) {
      console.error('❌ スタンプディレクトリ初期化失敗:', error);
      console.error('パス:', this.stampDir);
      console.error('エラーコード:', error.code);
      console.error('エラーメッセージ:', error.message);
      throw error;
    }
  }

  /**
   * ファイルが動画かどうかを判定
   * @param {string} filePath - ファイルパス
   * @returns {boolean}
   */
  isVideoFile(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    return ['.mp4', '.webm'].includes(ext);
  }

  isAnimatedImageFile(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    return ['.gif', '.webp', '.apng'].includes(ext);
  }

  async shouldUseGifThumbnail(srcPath) {
    if (this.isVideoFile(srcPath)) {
      return true;
    }

    const ext = path.extname(srcPath).toLowerCase();
    if (!['.gif', '.webp', '.apng'].includes(ext)) {
      return false;
    }

    try {
      const metadata = await sharp(srcPath, { animated: true }).metadata();
      return (metadata.pages || 1) > 1;
    } catch (error) {
      // メタデータ判定に失敗した場合は拡張子ベースでGIF生成を優先
      return true;
    }
  }

  getValidStampExtensions() {
    return ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.apng', '.mp4', '.webm'];
  }

  // ★ P0セキュリティ: 追加されるURL/ファイル名の拡張子を許可一覧で検証する。
  // これを通過しない .html/.svg/.exe 等はダウンロード前に拒否し、
  // /stamps 経由で自オリジンでのHTML実行（保存型XSS）を防ぐ。
  validateStampExtension(rawName) {
    if (typeof rawName !== 'string' || !rawName.trim()) {
      throw new Error('ファイル名を取得できません');
    }
    let pathname = rawName.trim();
    try {
      if (/^https?:\/\//i.test(pathname)) {
        pathname = new URL(pathname).pathname || '';
      }
    } catch (error) {
      // URL解析失敗時はそのままの文字列から拡張子を判定する
    }
    const ext = path.extname(pathname.split('?')[0]).toLowerCase();
    if (!this.getValidStampExtensions().includes(ext)) {
      throw new Error(`許可されていないファイル形式です: ${ext || '(拡張子なし)'}`);
    }
    return ext;
  }

  getThumbPath(stampId, ext = '.gif') {
    return path.join(this.thumbDir, `${stampId}${ext}`);
  }

  getThumbUrl(stampId, ext = '.gif') {
    return `/stamps/thumbs/${stampId}${ext}`;
  }

  async thumbFileExists(stampId, ext) {
    try {
      await fs.access(this.getThumbPath(stampId, ext));
      return true;
    } catch (error) {
      return false;
    }
  }

  async resolveExistingThumbUrl(stampId) {
    const candidates = ['.gif', '.png'];
    for (const ext of candidates) {
      if (await this.thumbFileExists(stampId, ext)) {
        return this.getThumbUrl(stampId, ext);
      }
    }
    return this.getThumbUrl(stampId, '.gif');
  }

  async resolveStaticThumbUrl(stampId) {
    if (await this.thumbFileExists(stampId, '.png')) {
      return this.getThumbUrl(stampId, '.png');
    }
    return this.resolveExistingThumbUrl(stampId);
  }

  getResizeOptions() {
    return {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    };
  }

  async createPngThumbnailFromImage(srcPath, stampId, size = this.thumbSize) {
    const thumbPath = this.getThumbPath(stampId, '.png');
    const resizeOptions = this.getResizeOptions();

    try {
      const metadata = await sharp(srcPath, { animated: true }).metadata();
      const isAnimated = (metadata.pages || 1) > 1;
      if (isAnimated) {
        await sharp(srcPath, { page: 0, pages: 1 })
          .resize(size, size, resizeOptions)
          .png({ compressionLevel: 9 })
          .toFile(thumbPath);
      } else {
        await sharp(srcPath)
          .resize(size, size, resizeOptions)
          .png({ compressionLevel: 9 })
          .toFile(thumbPath);
      }
      return thumbPath;
    } catch (error) {
      await sharp(srcPath)
        .resize(size, size, resizeOptions)
        .png({ compressionLevel: 9 })
        .toFile(thumbPath);
      return thumbPath;
    }
  }

  /**
   * Discord URLから画像をダウンロード
   * @param {string} discordUrl - Discord CDN URL
   * @param {string} stampId - スタンプID
   * @returns {Promise<string>} 保存したファイルパス
   */
  async downloadFromDiscord(discordUrl, stampId, maxSizeBytes = 50 * 1024 * 1024) {
    // 実際に取得する直前にも、DiscordのCDNと対応形式を検証する。
    if (!URLValidator.isDiscordCDNUrl(discordUrl)) throw new Error('Discord CDNドメインの検証に失敗しました');
    const url = new URL(discordUrl);
    const ext = this.validateStampExtension(url.pathname);
    const filePath = path.join(this.stampDir, stampId + ext);
    const timeoutMs = mediaTimeoutMs('download');
    const sizeError = () => new Error('ファイルサイズが上限を超えています');

    try {
      await new Promise((resolve, reject) => {
        const request = https.get(url, response => {
          if (response.statusCode !== 200) {
            response.destroy();
            reject(new Error('HTTP ' + response.statusCode));
            return;
          }
          if (Number(response.headers['content-length']) > maxSizeBytes) {
            response.destroy();
            reject(sizeError());
            return;
          }

          let bytes = 0;
          const limit = new Transform({
            transform(chunk, _encoding, callback) {
              bytes += chunk.length;
              if (bytes > maxSizeBytes) callback(sizeError());
              else callback(null, chunk);
            }
          });
          // ヘッダーに容量がなくても受信中に止め、ストリームを閉じてから片付ける。
          resolve(pipeline(response, limit, fsSync.createWriteStream(filePath)));
        });
        request.on('error', reject);
        request.setTimeout(timeoutMs, () => {
          request.destroy(new Error('ダウンロードがタイムアウトしました'));
        });
      });
      return filePath;
    } catch (error) {
      await fs.unlink(filePath).catch(() => {});
      throw error;
    }
  }

  /**
   * 動画からサムネイルを生成（ffmpegを使用）
   * @param {string} videoPath - 動画ファイルパス
   * @param {string} stampId - スタンプID
   * @param {number} size - サムネイルサイズ（デフォルト: this.thumbSize）
   * @returns {Promise<string>} サムネイルのパス
   */
  /** スタンプのフォルダの中のファイルか（見えない画面は /stamps/ からしか読めない） */
  usesMediaBackend(filePath) {
    return !!mediaBackend && path.resolve(path.dirname(filePath)) === path.resolve(this.stampDir);
  }

  async createVideoThumbnail(videoPath, stampId, size = this.thumbSize) {
    const thumbPath = this.getThumbPath(stampId, '.gif');
    if (this.usesMediaBackend(videoPath)) {
      // 最初の2秒を1秒6コマで切り出し、GIF にまとめる（ffmpeg の fps=6・2秒と同じ作り）
      const { frames, delayMs } = await mediaBackend.frames(videoPath, size);
      await sharp(frames, { join: { animated: true } })
        .gif({ loop: 0, delay: frames.map(() => delayMs), effort: 7 })
        .toFile(thumbPath);
      console.log(`✅ 動画サムネイル(GIF)生成成功: ${stampId}`);
      return thumbPath;
    }

    try {
      await new Promise((resolve, reject) => {
        // ★ M4: タイムアウト付き実行（ハング動画でサムネイル生成が永久に止まらない）
        const timeoutMs = mediaTimeoutMs('thumbnail');
        const guard = spawnGuarded(mediaTool('ffmpeg'), [
          '-ss', '0',
          '-t', '2',
          '-i', videoPath,
          '-vf', `fps=6,scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=black`,
          '-loop', '0',
          '-y',
          thumbPath
        ], timeoutMs);
        const ffmpeg = guard.child;

        ffmpeg.once('error', reject);
        ffmpeg.on('close', (code) => {
          if (guard.state.timedOut) {
            // kill 後に出力先は途中で切れた残物になるため消す（次回生成で再生成される）
            fs.unlink(thumbPath).catch(() => {});
            reject(new Error(`動画サムネイル生成がタイムアウトしました (${timeoutMs / 1000}秒)`));
          } else if (code === 0) {
            resolve();
          } else {
            reject(new Error(`ffmpeg exited with code ${code}`));
          }
        });

        ffmpeg.stderr.on('data', () => {
          // ffmpegの出力は無視（冗長なため）
        });
      });

      console.log(`✅ 動画サムネイル(GIF)生成成功: ${stampId}`);
      return thumbPath;
    } catch (error) {
      console.error(`❌ 動画サムネイル(GIF)生成失敗: ${stampId}`, error);
      throw error;
    }
  }

  async createVideoStaticThumbnail(videoPath, stampId, size = this.thumbSize) {
    const thumbPath = this.getThumbPath(stampId, '.png');
    if (this.usesMediaBackend(videoPath)) {
      await fs.writeFile(thumbPath, await mediaBackend.still(videoPath, size));
      console.log(`✅ 動画静止サムネイル(PNG)生成成功: ${stampId}`);
      return thumbPath;
    }

    await new Promise((resolve, reject) => {
      // ★ M4: タイムアウト付き実行
      const timeoutMs = mediaTimeoutMs('thumbnail');
      const guard = spawnGuarded(mediaTool('ffmpeg'), [
        '-ss', '0',
        '-i', videoPath,
        '-frames:v', '1',
        '-vf', `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=black`,
        '-y',
        thumbPath
      ], timeoutMs);
      const ffmpeg = guard.child;

      ffmpeg.once('error', reject);
      ffmpeg.on('close', (code) => {
        if (guard.state.timedOut) {
          fs.unlink(thumbPath).catch(() => {});
          reject(new Error(`動画静止サムネイル生成がタイムアウトしました (${timeoutMs / 1000}秒)`));
        } else if (code === 0) {
          resolve();
        } else {
          reject(new Error(`ffmpeg exited with code ${code}`));
        }
      });

      ffmpeg.stderr.on('data', () => {});
    });

    console.log(`✅ 動画静止サムネイル(PNG)生成成功: ${stampId}`);
    return thumbPath;
  }

  async createGifThumbnail(srcPath, stampId, size = this.thumbSize) {
    const thumbPath = this.getThumbPath(stampId, '.gif');
    const resizeOptions = this.getResizeOptions();

    // 大きなアニメーションはサムネイルに使うコマ数を抑え、元画像はそのまま使う。
    const metadata = await sharp(srcPath).metadata();
    const framePixels = metadata.width * (metadata.pageHeight || metadata.height);
    const frameBudget = Math.max(1, Math.floor(64 * 1024 * 1024 / framePixels));
    const input = metadata.pages * framePixels > 268402689 ? { pages: frameBudget } : { animated: true };
    await sharp(srcPath, input)
      .resize(size, size, resizeOptions)
      .gif({ effort: 7 })
      .toFile(thumbPath);

    return thumbPath;
  }

  /**
   * 通常表示用＋負荷軽減用のサムネイルを生成
   * @returns {Promise<{thumbPath: string, staticThumbPath: string, thumbUrl: string, staticThumbUrl: string}>}
   */
  async createThumbnail(srcPath, stampId, size = this.thumbSize) {
    try {
      if (this.isVideoFile(srcPath)) {
        const thumbPath = await this.createVideoThumbnail(srcPath, stampId, size);
        const staticThumbPath = await this.createVideoStaticThumbnail(srcPath, stampId, size);
        return {
          thumbPath,
          staticThumbPath,
          thumbUrl: this.getThumbUrl(stampId, '.gif'),
          staticThumbUrl: this.getThumbUrl(stampId, '.png')
        };
      }

      const useGif = await this.shouldUseGifThumbnail(srcPath);
      let thumbPath;
      let staticThumbPath;

      if (useGif) {
        thumbPath = await this.createGifThumbnail(srcPath, stampId, size);
        staticThumbPath = await this.createPngThumbnailFromImage(srcPath, stampId, size);
      } else {
        staticThumbPath = await this.createPngThumbnailFromImage(srcPath, stampId, size);
        thumbPath = staticThumbPath;
      }

      const thumbExt = path.extname(thumbPath).toLowerCase();
      console.log(`✅ サムネイル生成成功: ${stampId} (${thumbExt.replace('.', '')} + PNG)`);
      return {
        thumbPath,
        staticThumbPath,
        thumbUrl: this.getThumbUrl(stampId, thumbExt),
        staticThumbUrl: this.getThumbUrl(stampId, '.png')
      };
    } catch (error) {
      console.error(`❌ サムネイル生成失敗: ${stampId}`, error);
      throw error;
    }
  }

  /**
   * Discord URLからスタンプを追加
   * @param {string} discordUrl - Discord CDN URL
   * @param {string} stampId - スタンプID
   * @returns {Promise<object>} スタンプ情報
   */
  async addStampFromDiscord(discordUrl, stampId, maxSizeBytes) {
    try {
      // 1. Discord URLから画像をダウンロード
      const filePath = await this.downloadFromDiscord(discordUrl, stampId, maxSizeBytes);
      const filename = path.basename(filePath);

      let width, height;

      // 2. メタデータ取得（動画と画像で処理を分ける）
      if (this.isVideoFile(filePath)) {
        // 動画の場合はffprobeでメタデータ取得
        const metadata = await this.getVideoMetadata(filePath);
        width = metadata.width;
        height = metadata.height;
      } else {
        // 画像の場合はsharpでメタデータ取得
        const metadata = await sharp(filePath).metadata();
        width = metadata.width;
        height = metadata.height;
      }

      // 3. サムネイル生成
      const thumbs = await this.createThumbnail(filePath, stampId);

      // ファイルサイズを取得
      const stats = await fs.stat(filePath);
      const fileSizeBytes = stats.size;

      const stampInfo = {
        id: stampId,
        filename: filename,
        url: `/stamps/${filename}`,
        thumbUrl: thumbs.thumbUrl,
        staticThumbUrl: thumbs.staticThumbUrl,
        sourceUrl: discordUrl,
        enabled: true,
        lastUsedAt: 0,
        createdAt: Date.now(),
        size: { width, height },
        fileSizeBytes: fileSizeBytes,
        isVideo: this.isVideoFile(filePath)
      };

      console.log(`✅ Discord URLからスタンプ追加成功: ${stampInfo.filename}`);
      return stampInfo;
    } catch (error) {
      console.error('❌ Discord URLからスタンプ追加失敗:', error);
      throw error;
    }
  }

  /**
   * 動画のメタデータを取得（ffprobeを使用）
   * @param {string} videoPath - 動画ファイルパス
   * @returns {Promise<{width: number, height: number, duration: number}>}
   */
  async getVideoMetadata(videoPath) {
    if (this.usesMediaBackend(videoPath)) {
      const info = await mediaBackend.probe(videoPath);
      if (!info?.width || !info?.height) throw new Error('動画の大きさを読み取れません');
      return { width: info.width, height: info.height, duration: Number(info.duration) || 0 };
    }
    return new Promise((resolve, reject) => {
      // ★ M4: ffprobe にもタイムアウト（細工ファイルで ffprobe が固まっても永止しない）
      const timeoutMs = mediaTimeoutMs('probe');
      const guard = spawnGuarded(mediaTool('ffprobe'), [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,duration',
        '-of', 'json',
        videoPath
      ], timeoutMs);
      const ffprobe = guard.child;

      let output = '';

      ffprobe.stdout.on('data', (data) => {
        output += data.toString();
      });

      ffprobe.once('error', reject);
      ffprobe.on('close', (code) => {
        if (guard.state.timedOut) {
          reject(new Error(`ffprobe がタイムアウトしました (${timeoutMs / 1000}秒)`));
          return;
        }
        if (code !== 0) {
          reject(new Error(`ffprobe exited with code ${code}`));
          return;
        }

        try {
          const json = JSON.parse(output);
          const stream = json.streams[0];
          resolve({
            width: stream.width,
            height: stream.height,
            duration: parseFloat(stream.duration) || 0
          });
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  /**
   * Base64データからスタンプを追加
   * @param {string} filename - ファイル名
   * @param {string} base64Data - Base64エンコードされた画像データ
   * @returns {Promise<object>} スタンプ情報
   */
  async addStampFromBase64(filename, base64Data, maxBytes = null) {
    const stampId = generateStampId();
    // ★ P0セキュリティ: Base64追加でも拡張子を許可一覧で検証する
    const ext = this.validateStampExtension(filename);
    const stampPath = path.join(this.stampDir, `${stampId}${ext}`);

    try {
      // 1. Base64をデコードしてファイル保存
      const base64String = base64Data.replace(/^data:(image|video)\/\w+;base64,/, '');
      if (maxBytes) {
        const estimatedBytes = Math.floor((base64String.length * 3) / 4);
        if (estimatedBytes > maxBytes) {
          throw new Error('ファイルサイズが上限を超えています');
        }
      }
      const buffer = Buffer.from(base64String, 'base64');
      if (maxBytes && buffer.length > maxBytes) {
        throw new Error('ファイルサイズが上限を超えています');
      }
      await fs.writeFile(stampPath, buffer);

      let width, height;

      // 2. メタデータ取得（動画と画像で処理を分ける）
      if (this.isVideoFile(stampPath)) {
        // 動画の場合
        const metadata = await this.getVideoMetadata(stampPath);
        width = metadata.width;
        height = metadata.height;
      } else {
        // 画像の場合
        const metadata = await sharp(stampPath).metadata();
        width = metadata.width;
        height = metadata.height;
      }

      // 3. サムネイル生成
      const thumbs = await this.createThumbnail(stampPath, stampId);

      const stampInfo = {
        id: stampId,
        filename: `${stampId}${ext}`,
        url: `/stamps/${stampId}${ext}`,
        thumbUrl: thumbs.thumbUrl,
        staticThumbUrl: thumbs.staticThumbUrl,
        enabled: true,
        lastUsedAt: 0,
        createdAt: Date.now(),
        size: { width, height },
        isVideo: this.isVideoFile(stampPath)
      };

      console.log(`✅ スタンプ追加成功: ${stampInfo.filename} ${stampInfo.isVideo ? '(動画)' : '(画像)'}`);
      return stampInfo;
    } catch (error) {
      await this.cleanupStampArtifacts(stampId, stampPath).catch(() => {});
      throw error;
    }
  }

  /**
   * スタンプ追加処理（ファイルパスから）
   * @param {string} srcPath - 元画像のパス
   * @param {string} stampId - スタンプID
   * @returns {Promise<object>} スタンプ情報
   */
  async addStamp(srcPath, stampId) {
    const ext = this.validateStampExtension(srcPath);
    const stampPath = path.join(this.stampDir, `${stampId}${ext}`);

    try {
      // 1. ファイルをコピー
      await fs.copyFile(srcPath, stampPath);

      let width, height;

      // 2. サイズチェック（動画と画像で処理を分ける）
      if (this.isVideoFile(stampPath)) {
        const metadata = await this.getVideoMetadata(stampPath);
        width = metadata.width;
        height = metadata.height;
      } else {
        const metadata = await sharp(stampPath).metadata();
        width = metadata.width;
        height = metadata.height;
      }

      // 3. サムネイル生成
      const thumbs = await this.createThumbnail(stampPath, stampId);

      return {
        id: stampId,
        path: stampPath,
        thumbnail: thumbs.thumbPath,
        staticThumbnail: thumbs.staticThumbPath,
        size: { width, height },
        isVideo: this.isVideoFile(stampPath)
      };
    } catch (error) {
      // エラー時はファイルを削除
      try {
        await fs.unlink(stampPath);
      } catch (e) {
        // 削除失敗は無視
      }
      throw error;
    }
  }

  /**
   * スタンプ一覧取得（メタデータ付き）
   * @returns {Promise<Array<object>>} スタンプ情報の配列
   */
  async getStampList() {
    try {
      const files = await fs.readdir(this.stampDir);
      const validExts = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.apng', '.mp4', '.webm'];
      
      const stampFiles = files.filter(file => {
        const ext = path.extname(file).toLowerCase();
        return validExts.includes(ext) && file.startsWith('s_');
      });

      // スタンプ情報を構築
      const stamps = await Promise.all(stampFiles.map(async (file) => {
        const stampId = path.basename(file, path.extname(file));
        const isVideo = this.isVideoFile(file);
        const thumbUrl = await this.resolveExistingThumbUrl(stampId);
        const staticThumbUrl = await this.resolveStaticThumbUrl(stampId);

        return {
          id: stampId,
          filename: file,
          url: `/stamps/${file}`,
          thumbUrl,
          staticThumbUrl,
          enabled: true,
          lastUsedAt: 0,
          createdAt: parseInt(stampId.replace('s_', '')) || 0,
          isVideo: isVideo
        };
      }));

      // 作成日時でソート（新しい順）
      stamps.sort((a, b) => b.createdAt - a.createdAt);

      return stamps;
    } catch (error) {
      console.error('❌ スタンプ一覧取得失敗:', error);
      return [];
    }
  }

  /**
   * スタンプ一覧取得（ファイル名のみ）
   * @returns {Promise<Array<string>>} スタンプファイル名の配列
   */
  async listStamps() {
    try {
      const files = await fs.readdir(this.stampDir);
      const validExts = this.getValidStampExtensions();
      
      return files.filter(file => {
        const ext = path.extname(file).toLowerCase();
        return validExts.includes(ext);
      });
    } catch (error) {
      console.error('❌ スタンプ一覧取得失敗:', error);
      return [];
    }
  }

  async resolveStampFileById(stampId) {
    const files = await fs.readdir(this.stampDir);
    const validExts = this.getValidStampExtensions();
    const exact = files.find((file) => {
      const ext = path.extname(file).toLowerCase();
      if (!validExts.includes(ext)) return false;
      return path.basename(file, ext) === stampId;
    });
    if (exact) return exact;
    // ★ 修正: 旧バージョンで無許可拡張子（.avif 等）のまま保存された本体も
    // スタンプ実体として解決する。無許可拡張子の本体はダウンロード経路が
    // 通らないため新規には増えないが、既存分が resolve できず
    // 「サムネイル再生成/削除がスタンプファイルが見つかりません で失敗する」
    // 実害が出ていた。中身はブラウザ/sharp が拡張子でなく内容で判定するため、
    // このファイルが実WebP等の場合は正常に処理できる。
    // 実AVIF等 sharp が復号できないものは呼び出し側の try/catch で失敗扱いになる。
    const fallback = files.find((file) => {
      const ext = path.extname(file).toLowerCase();
      if (!ext || ext === '.tmp') return false;
      return path.basename(file, ext) === stampId;
    });
    return fallback || null;
  }

  async readExistingStamp(filename) {
    if (path.basename(filename) !== filename) throw new Error('スタンプファイル名が不正です');
    this.validateStampExtension(filename);
    const id = path.parse(filename).name;
    if (!STAMP_ID_PATTERN.test(id)) throw new Error('スタンプIDが不正です');

    const filePath = path.join(this.stampDir, filename);
    const file = await fs.lstat(filePath);
    if (!file.isFile() || file.size === 0) throw new Error('スタンプファイルが不正です');

    const isVideo = this.isVideoFile(filePath);
    if (isVideo) {
      const metadata = await this.getVideoMetadata(filePath);
      if (!(metadata.width > 0 && metadata.height > 0)) throw new Error('動画を読み込めません');
    } else {
      const metadata = await sharp(filePath).metadata();
      if (!['png', 'jpeg', 'gif', 'webp'].includes(metadata.format)) throw new Error('画像形式が不正です');
    }

    const thumbs = await this.thumbFileExists(id, '.png')
      ? { thumbUrl: await this.resolveExistingThumbUrl(id), staticThumbUrl: this.getThumbUrl(id, '.png') }
      : await this.createThumbnail(filePath, id);
    return { id, url: '/stamps/' + filename, thumbUrl: thumbs.thumbUrl,
      staticThumbUrl: thumbs.staticThumbUrl, isVideo, createdAt: file.mtimeMs };
  }

  async regenerateThumbnailById(stampId) {
    const targetFile = await this.resolveStampFileById(stampId);
    if (!targetFile) {
      throw new Error(`スタンプファイルが見つかりません: ${stampId}`);
    }

    const srcPath = path.join(this.stampDir, targetFile);
    const thumbs = await this.createThumbnail(srcPath, stampId);
    return {
      stampId,
      thumbUrl: thumbs.thumbUrl,
      staticThumbUrl: thumbs.staticThumbUrl
    };
  }

  async regenerateThumbnailsByIds(stampIds, onProgress = null) {
    const result = {
      total: Array.isArray(stampIds) ? stampIds.length : 0,
      successCount: 0,
      failCount: 0,
      failedIds: [],
      regenerated: []
    };

    for (let index = 0; index < stampIds.length; index += 1) {
      const stampId = stampIds[index];
      try {
        const regenerated = await this.regenerateThumbnailById(stampId);
        result.successCount += 1;
        result.regenerated.push(regenerated);
      } catch (error) {
        result.failCount += 1;
        result.failedIds.push(stampId);
        console.error(`❌ サムネイル再生成失敗: ${stampId}`, error);
      }

      if (typeof onProgress === 'function') {
        onProgress({
          current: index + 1,
          total: result.total,
          stampId,
          successCount: result.successCount,
          failCount: result.failCount
        });
      }
    }

    return result;
  }

  async regenerateAllThumbnails(onProgress = null) {
    const files = await fs.readdir(this.stampDir);
    const validExts = this.getValidStampExtensions();
    const stampIds = files
      .filter((file) => {
        const ext = path.extname(file).toLowerCase();
        return validExts.includes(ext) && file.startsWith('s_');
      })
      .map((file) => path.basename(file, path.extname(file)));

    return this.regenerateThumbnailsByIds(stampIds, onProgress);
  }

  /**
   * 動画のラウドネス計測（EBU R128 / ffmpeg loudnorm）
   * @param {string} videoPath - 動画ファイルパス
   * @returns {Promise<number>} 統合ラウドネス（LUFS）
   */
  async measureLoudness(videoPath) {
    if (this.usesMediaBackend(videoPath)) {
      const lufs = await mediaBackend.loudness(videoPath);
      if (!Number.isFinite(lufs)) throw new Error('ラウドネス計測の結果を読み取れません');
      return lufs;
    }
    return new Promise((resolve, reject) => {
      // ★ M4: ラウドネス計測はファイル全体を流すため長め上限、それでもハングは切る
      const timeoutMs = mediaTimeoutMs('loudnorm');
      const guard = spawnGuarded(mediaTool('ffmpeg'), [
        '-i', videoPath,
        '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
        '-f', 'null', '-'
      ], timeoutMs);
      const ffmpeg = guard.child;

      let stderr = '';
      ffmpeg.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      ffmpeg.once('error', reject);
      ffmpeg.on('close', (code) => {
        const match = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/s);
        if (match) {
          try {
            const json = JSON.parse(match[0]);
            const inputI = parseFloat(json.input_i);
            if (Number.isFinite(inputI)) {
              resolve(inputI);
              return;
            }
          } catch (e) {
            // JSON解析失敗は下にfallthrough
          }
        }
        if (guard.state.timedOut) {
          reject(new Error(`ラウドネス計測がタイムアウトしました (${timeoutMs / 1000}秒)`));
        } else if (code !== 0) {
          reject(new Error(`ffmpeg exited with code ${code}`));
        } else {
          reject(new Error('ラウドネス計測出力の解析に失敗しました'));
        }
      });
    });
  }

  /**
   * スタンプIDからラウドネスを計測（動画のみ）
   * @param {string} stampId
   * @returns {Promise<number|null>} LUFS。動画以外または失敗時はnull
   */
  async measureLoudnessByStampId(stampId) {
    const targetFile = await this.resolveStampFileById(stampId);
    if (!targetFile) {
      throw new Error(`スタンプファイルが見つかりません: ${stampId}`);
    }
    const srcPath = path.join(this.stampDir, targetFile);
    if (!this.isVideoFile(srcPath)) {
      return null;
    }
    const lufs = await this.measureLoudness(srcPath);
    console.log(`✅ ラウドネス計測成功: ${stampId} (${lufs} LUFS)`);
    return lufs;
  }

  /**
   * 複数スタンプのラウドネスを一括計測
   * @param {string[]} stampIds
   * @param {Function|null} onProgress
   * @returns {Promise<object>} { total, successCount, failCount, failedIds, loudnessById }
   */
  async measureLoudnessByIds(stampIds, onProgress = null) {
    const result = {
      total: Array.isArray(stampIds) ? stampIds.length : 0,
      successCount: 0,
      failCount: 0,
      failedIds: [],
      loudnessById: {}
    };

    for (let index = 0; index < stampIds.length; index += 1) {
      const stampId = stampIds[index];
      try {
        const lufs = await this.measureLoudnessByStampId(stampId);
        if (lufs !== null) {
          result.loudnessById[stampId] = lufs;
        }
        result.successCount += 1;
      } catch (error) {
        result.failCount += 1;
        result.failedIds.push(stampId);
        console.error(`❌ ラウドネス計測失敗: ${stampId}`, error);
      }

      if (typeof onProgress === 'function') {
        onProgress({
          current: index + 1,
          total: result.total,
          stampId,
          successCount: result.successCount,
          failCount: result.failCount
        });
      }
    }

    return result;
  }

  /**
   * 全スタンプのラウドネスを一括計測（動画のみ対象）
   * @param {Function|null} onProgress
   */
  async measureAllLoudness(onProgress = null) {
    const files = await fs.readdir(this.stampDir);
    const videoExts = ['.mp4', '.webm'];
    const stampIds = files
      .filter((file) => {
        const ext = path.extname(file).toLowerCase();
        return videoExts.includes(ext) && file.startsWith('s_');
      })
      .map((file) => path.basename(file, path.extname(file)));

    return this.measureLoudnessByIds(stampIds, onProgress);
  }

  /**
   * ★ P1: 追加失敗時の後始末。元ファイルと生成途中のサムネイルを消す。
   * （従来はサイズ超過経路しか掃除しておらず、上限到達・メタデータ解析失敗・
   *   ID重複などでダウンロード済みファイルが孤立残存していた）
   * @param {string} stampId
   * @param {string|null} filePath - 保存済みならそのパス（無ければ stampId から探索）
   */
  async cleanupStampArtifacts(stampId, filePath = null) {
    try {
      if (filePath) {
        await fs.unlink(filePath).catch(() => {});
      } else {
        const target = await this.resolveStampFileById(stampId);
        if (target) await fs.unlink(path.join(this.stampDir, target)).catch(() => {});
      }
      for (const ext of ['.gif', '.png']) {
        await fs.unlink(this.getThumbPath(stampId, ext)).catch(() => {});
      }
    } catch (error) {
      console.error(`[STAMP-HANDLER] 失敗後クリーンアップエラー: ${stampId}`, error);
    }
  }

  /**
   * ★ P1: 孤立ファイルの検出（起動時 GC 用、デフォルトは dry-run）。
   * 孤立本体 = stamps直下で、スタンプID(s_...)形式なのに一覧が参照していないもの。
   * 孤立サムネ = 本体が居ないもの、または一覧がサムネ参照を持つスタンプの
   * 未参照サムネ（再生成で余った旧サムネ）。
   * @param {{files: Set<string>, thumbUrls: Set<string>, thumbBases: Set<string>}} known
   *        StampManager.getKnownFileSet() の結果
   * @param {boolean} apply - true で実削除
   * @returns {Promise<object>} { orphanFiles, orphanThumbs, deletedFiles, deletedThumbs, skipped }
   */
  async collectOrphanFiles(known, apply = false) {
    const result = { orphanFiles: [], orphanThumbs: [], deletedFiles: 0, deletedThumbs: 0, skipped: [] };
    const validExts = new Set(this.getValidStampExtensions());

    // 1) 本体ファイル
    let files = [];
    try {
      files = await fs.readdir(this.stampDir);
    } catch (error) {
      console.error('[STAMP-GC] stampsディレクトリ読み込み失敗:', error);
      return result;
    }

    // 実在する本体ファイルのID集合（サムネイル側の孤立判定にも使う）
    const existingStampBases = new Set();

    for (const file of files) {
      const stat = await fs.stat(path.join(this.stampDir, file)).catch(() => null);
      if (!stat || !stat.isFile()) continue;
      const ext = path.extname(file).toLowerCase();
      const base = path.basename(file, path.extname(file));
      // ID規約外 → 孤立本体の判定对象にしない（削除せずスキップ報告）
      if (!STAMP_ID_PATTERN.test(base)) {
        if (ext !== '.tmp') result.skipped.push(file);
        continue;
      }
      // ★ 修正: ID規約に一致するファイルは、拡張子が無許可（.avif 等の旧保存分）
      // でも「本体が存在する」として登録する。これがないと本体 .avif が
      // existingStampBases に入らず、帰属サムネイルが「本体なし＝孤立」と
      // 誤判定されて実スタンプのサムネが誤削除された（2026-10-24 GCで発生）。
      // 無許可拡張子の本体そのものは従来どおり削除せず skipped 報告に留める。
      existingStampBases.add(base);
      if (!validExts.has(ext)) {
        if (ext !== '.tmp') result.skipped.push(file);
        continue;
      }
      if (!known.files.has(file)) {
        result.orphanFiles.push(file);
        if (apply) {
          await fs.unlink(path.join(this.stampDir, file)).then(() => { result.deletedFiles += 1; }).catch(() => {});
        }
      }
    }

    // 2) サムネイル
    let thumbs = [];
    try {
      thumbs = await fs.readdir(this.thumbDir);
    } catch (error) {
      console.error('[STAMP-GC] thumbsディレクトリ読み込み失敗:', error);
      return result;
    }

    for (const thumb of thumbs) {
      const ext = path.extname(thumb).toLowerCase();
      if (ext !== '.gif' && ext !== '.png') continue;
      const base = path.basename(thumb, ext);
      if (!STAMP_ID_PATTERN.test(base)) continue;
      const thumbPath = path.join(this.thumbDir, thumb);
      const thumbStat = await fs.stat(thumbPath).catch(() => null);
      if (!thumbStat || !thumbStat.isFile()) continue;

      const stampFileExists = existingStampBases.has(base);
      // 本体が居ない → 孤立。
      // 本体が居て、そのスタンプが一覧でサムネ参照を持っている → 未参照サムネは孤立（再生成残り等）。
      // 本体が居て、一覧がサムネ参照を持たない旧データ → convention解決に任せるため生存扱い（誤削除防止）。
      const orphan = !stampFileExists || (known.thumbBases.has(base) && !known.thumbUrls.has(thumb));
      if (orphan) {
        result.orphanThumbs.push(thumb);
        if (apply) {
          await fs.unlink(thumbPath).then(() => { result.deletedThumbs += 1; }).catch(() => {});
        }
      }
    }

    return result;
  }

  /**
   * スタンプ削除
   * @param {string} stampId - 削除するスタンプID
   */
  async deleteStamp(stampId) {
    try {
      // 元画像を削除
      const target = await this.resolveStampFileById(stampId);
      
      if (target) {
        await fs.unlink(path.join(this.stampDir, target));
      }

      // サムネイルを削除（新形式GIF + 旧形式PNG）
      for (const ext of ['.gif', '.png']) {
        const thumbPath = this.getThumbPath(stampId, ext);
        try {
          await fs.unlink(thumbPath);
        } catch (e) {
          // サムネイルが無い場合は無視
        }
      }

      console.log(`✅ スタンプ削除成功: ${stampId}`);
    } catch (error) {
      console.error(`❌ スタンプ削除失敗: ${stampId}`, error);
      throw error;
    }
  }
}

module.exports = StampHandler;
module.exports.generateStampId = generateStampId;
// ★ M4テスティングフック（サーバー動作には無関係。spawnGuarded/env検証のみ公開）
module.exports.__test = { spawnGuarded, mediaTimeoutMs, MEDIA_TIMEOUTS };

/** 動画の下ごしらえの担い手を決める（アプリの起動時に windows/media-worker.js を渡す） */
module.exports.setMediaBackend = (backend) => { mediaBackend = backend || null; };

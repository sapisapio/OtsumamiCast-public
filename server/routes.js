const express = require('express');
const path = require('path');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const imageStore = require('./image-store');

// 設定ファイルからスタンプディレクトリを取得
const CONFIG = require('../config/default');

/**
 * YP（イエローページ）データを取得
 * ★ P2: 応答サイズに上限を設ける（上限超過で切断）。外部 YP サーバーの
 * 異常応答・悪意ある応答をそのままメモリに積まないため。
 * @param {string} url - YP URL
 * @returns {Promise<string>} YPデータ（テキスト）
 */
const YP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2MB

function fetchYP(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    
    const request = client.get(url, (response) => {
      // Content-Length が上限超過なら本文を読まずに打ち切る
      const declared = parseInt(response.headers['content-length'] || '0', 10);
      if (declared > YP_MAX_RESPONSE_BYTES) {
        response.resume();
        reject(new Error(`YP応答が大きすぎます: ${declared} bytes`));
        return;
      }

      const chunks = [];
      let received = 0;
      let aborted = false;

      response.on('data', (chunk) => {
        if (aborted) return;
        received += chunk.length;
        if (received > YP_MAX_RESPONSE_BYTES) {
          aborted = true;
          response.destroy();
          reject(new Error(`YP応答が上限(${YP_MAX_RESPONSE_BYTES} bytes)を超過`));
          return;
        }
        chunks.push(chunk);
      });
      
      response.on('end', () => {
        if (aborted) return;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      response.on('aborted', () => {
        if (!aborted) reject(new Error('YP応答が中断されました'));
      });
    }).on('error', reject);
    request.setTimeout(CONFIG.API.YP_TIMEOUT, () => request.destroy(new Error('YP取得タイムアウト')));
  });
}

// ★ P2: /api/yp は公開 GET（リモートから叩ける）で、従来はリクエスト毎に
// 外部 YP サーバー 2 件へ再-fetch していた。60 秒の共有キャッシュで
// 中継負荷と外部依存を削減する（YP 一覧は本来数分単位でしか変わらない）。
const YP_CACHE_TTL_MS = 60 * 1000;
let ypCache = { data: null, expiresAt: 0, pending: null };

function getCachedOrFetchYP() {
  const now = Date.now();
  if (ypCache.data !== null && now < ypCache.expiresAt) {
    return Promise.resolve(ypCache.data);
  }
  if (ypCache.pending) return ypCache.pending; // 同時リクエストは共有

  const pending = (async () => {
    const results = await Promise.allSettled([
      fetchYP('http://bayonet.ddo.jp/sp/index.txt'),
      fetchYP('https://p-at.net/index.txt')
    ]);
    let combinedData = '';
    if (results[0].status === 'fulfilled' && results[0].value) {
      combinedData += results[0].value.trim();
    }
    if (results[1].status === 'fulfilled' && results[1].value) {
      if (combinedData) combinedData += '\n';
      combinedData += results[1].value.trim();
    }
    // 両方失敗ならエラー扱い（従来同様 500 を返す）。片方成功なら部分データで OK。
    if (results.every((r) => r.status !== 'fulfilled')) {
      throw results[0].reason || new Error('YP取得失敗');
    }
    return combinedData;
  })();

  ypCache.pending = pending
    .then((data) => {
      ypCache = { data, expiresAt: Date.now() + YP_CACHE_TTL_MS, pending: null };
      return data;
    })
    .catch((error) => {
      // 失敗はキャッシュせず即解除（次回リクエストで再取得）
      ypCache = { data: null, expiresAt: 0, pending: null };
      throw error;
    });
  return ypCache.pending;
}

/**
 * APIルートを設定
 * @param {express.Application} app - Expressアプリ
 * @param {UPnPManager} upnpManager - UPnPマネージャー
 * @param {StampHandler} stampHandler - スタンプハンドラー
 * @param {StampManager} stampManager - スタンプマネージャー
 * @param {StampConfig} stampConfig - スタンプ設定
 * @param {ProfileConfig} profileConfig - プロフィール設定
 * @param {OhinerimakiConfig} ohinerimakiConfig - おひねり設定
 * @param {VcastConfig} vcastConfig - Vcast設定
 * @param {VcastState} vcastState - Vcast状態
 */
function setupRoutes(
  app,
  upnpManager,
  stampHandler,
  stampManager = null,
  stampConfig = null,
  profileConfig = null,
  ohinerimakiConfig = null,
  vcastConfig = null,
  vcastState = null,
  wsManager = null
) {
  // ★ M1対策 (2026-10-26): ソケットIPがループバックでも、Host ヘッダが
  // localhost/127.x/::1 のリテラルでない要求はリモート扱いにする。
  // DNSリボーディング（攻撃者ドメイン→127.0.0.1）ではソケットIPが本物の
  // 127.0.0.1 になり、Origin も Host と同じ攻撃者ドメインで揃うため、
  // IP+Origin一致だけの従来検査では「ローカル限定ゲート」「stamp-config の
  // パスワードストリップ免除」の両方を突破できた。Host の正当性検査を
  // isLocalRequest 1箇所に集約し、ゲート・GET ストリップ・UPnP・BAN・
  // 通知系など全利用箇所に一様に効かせる。
  const isLocalRequest = (req) => {
    const ip = req.ip || '';
    const ipLocal = ip === '::1' || ip === '::ffff:127.0.0.1' || /^127\./.test(ip);
    if (!ipLocal) return false;
    return require('../config/app-settings').isLocalHostHeader(req.headers.host);
  };

  const upnpPort = CONFIG.UPNP.PUBLIC_PORT || 7244;
  
  // ★ P2性能: /api の JSON responses を gzip 圧縮（依存追加なし、zlib 直接）。
  // stamp-config / stamp-list など数百KBの GET 応答の通信量を削減する。
  // 圧縮は 1KB 以上の JSON のみ。ストリーミング/スタティック配信には干渉しない。
  app.use('/api', (req, res, next) => {
    if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return next();
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      try {
        const payload = Buffer.from(JSON.stringify(body));
        if (payload.length < 1024) return originalJson(body);
        const gz = zlib.gzipSync(payload, { level: 6 });
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        return res.end(gz);
      } catch (error) {
        res.removeHeader('Content-Encoding');
        return originalJson(body);
      }
    };
    next();
  });

  // ★ P1セキュリティ: 管理操作はローカルのアプリ画面からのみ受け付ける。
  // このゲートはボディ解析より「前」に置かなければならない（routes.js 末尾参照）。
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origin = req.headers.origin;
    const expected = req.protocol + '://' + req.headers.host;
    if (!isLocalRequest(req) || (origin && origin !== expected)) {
      return res.status(403).json({ success: false, error: '管理操作はローカル接続のみ利用できます' });
    }
    next();
  });

  // ★ P1セキュリティ: JSONボディパーサーを /api のローカルゲート後方へ移設した。
  // 従来は server/index.js で app.use(express.json({limit:'150mb'})) を全アプリ・
  // 全ルートに認可より先で適用していたため、リモートから POST /api/* へ巨大 JSON を
  // 並列投下されるだけで 403 になる前にメモリを消費した（リモート DoS 経路）。
  // /api 以外のルートで req.body を読む処理は存在しないため、従来動作は保持される。
  // 150MB は Vcast アバター（Base64）用の上限で、ゲート通過後＝ローカルのみが到達できる。
  app.use('/api', express.json({ limit: '150mb' }));
  // アプリから接続したリスナーが取得する公開情報のみCORSを許可する。
  app.get('/api/public/ohinerimaki-config', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ success: true, config: ohinerimakiConfig?.getConfig() || {} });
  });
  app.use((req, res, next) => {
    if (/^\/(?:profile-config|stamp-config)\.json$/.test(req.path)) return res.sendStatus(404);
    next();
  });

  // ===== 静的ファイル配信 =====
  // 利用者が持ち込むファイル（スタンプ・画像）は、中身を推測させず、
  // 万一 HTML などが置かれていてもスクリプトを動かさない（拡張子の制限より前に
  // 登録されたファイルや、手で置かれたファイルへの備え）。
  // 画像・動画を <img>/<video> で表示するときには影響しない。
  const setUploadSafetyHeaders = (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
  };
  // ★ 画像フォルダを公開（プロフィール/Vcast）
  console.log(`[ROUTES] 画像フォルダを公開: ${CONFIG.SERVER.IMAGE_DIR}`);
  app.use(
    CONFIG.SERVER.IMAGE_PUBLIC_PATH,
    express.static(CONFIG.SERVER.IMAGE_DIR, {
      maxAge: '30d',
      setHeaders: (res) => {
        setUploadSafetyHeaders(res);
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      }
    })
  );

  // ★ スタンプフォルダを明示的に公開（CONFIG.SERVER.STAMP_DIRを使用）
  console.log(`[ROUTES] スタンプフォルダを公開: ${CONFIG.SERVER.STAMP_DIR}`);
  app.use('/stamps', express.static(CONFIG.SERVER.STAMP_DIR, {
    setHeaders(res, filename) {
      setUploadSafetyHeaders(res);
      // 再生成時にURLのvだけを更新する。旧URLは再検証可能なままにする。
      if (res.req.query.v && /^\d+$/.test(String(res.req.query.v))) {
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      }
    }
  }));

  // public 配信は最後にして、/images や /stamps を優先させる
  // ★ 修正: html/js/css に no-cache（毎回ETag再検証）を明示する。
  // 従来は Cache-Control 未設定で、ブラウザが Last-Modified 起点の
  // ヒューリスティックキャッシュ（数時間〜数日）で更新済みJSを再取得しないことがあり、
  // リスナー側だけ古い websocket.js を使い続けて新機能が効かない事故が起きた
  // （重複追加トーストがリスナーに出ない等）。304再検証なので転送量は軽いまま。
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    setHeaders(res, filePath) {
      if (/\.(?:html|js|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  }));
  
  // ===== YP（イエローページ）API =====
  
  // YP一覧取得（2つのサーバーから取得して統合、60秒共有キャッシュ経由）
  app.get('/api/yp', async (req, res) => {
    try {
      const combinedData = await getCachedOrFetchYP();

      // 重複を除去
      const lines = combinedData.split('\n');
      const uniqueLines = [...new Set(lines)].filter(line => line.trim());

      const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
      const parsedEntries = uniqueLines.map((line) => {
        const fields = line.split('<>');
        const channelName = fields[0] || '';
        const detail = fields[5] || '';
        const comment = fields[17] || '';
        const hasDollar = /[$＄]/.test(detail) || /[$＄]/.test(comment);
        const displayName = `${hasDollar ? '【$】' : ''}${channelName}`;
        fields[0] = displayName;
        return {
          line: fields.join('<>'),
          sortKey: displayName,
          hasDollar
        };
      });

      const sortedEntries = parsedEntries.sort((a, b) => {
        if (a.hasDollar !== b.hasDollar) {
          return a.hasDollar ? -1 : 1;
        }
        return collator.compare(a.sortKey, b.sortKey);
      });

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.send(sortedEntries.map(entry => entry.line).join('\n'));

      console.log(`  YP取得成功: ${sortedEntries.length}件`);
    } catch (error) {
      console.error('? YP取得失敗:', error);
      res.status(500).send('YP取得失敗');
    }
  });

  // ===== UPnP API =====
  
  // ポート開放
  app.post('/api/upnp/open', async (req, res) => {
    if (!isLocalRequest(req)) {
      res.status(403).json({
        success: false,
        message: 'UPnP は localhost のみ実行可能です'
      });
      return;
    }
    const result = await upnpManager.openPort(upnpPort);
    res.json(result);
  });

  // ポート閉鎖
  app.post('/api/upnp/close', async (req, res) => {
    if (!isLocalRequest(req)) {
      res.status(403).json({
        success: false,
        message: 'UPnP は localhost のみ実行可能です'
      });
      return;
    }
    const result = await upnpManager.closePort(upnpPort);
    res.json(result);
  });

  // 外部IP取得
  app.get('/api/upnp/ip', async (req, res) => {
    if (!isLocalRequest(req)) {
      res.status(403).json({
        success: false,
        message: 'UPnP は localhost のみ実行可能です'
      });
      return;
    }
    const ip = await upnpManager.getExternalIP();
    res.json({ ip });
  });

  // ===== スタンプ API =====

  // スタンプ一覧取得
  app.get('/api/stamps', async (req, res) => {
    try {
      const stamps = stampManager ? stampManager.getStamps() : [];
      res.json({ success: true, stamps });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // スタンプ一覧（版つき。リスナーも使うので /api/public/ の下）。画面は「一覧が変わった」の知らせを受けたときだけ取りに来る。
  // /api の JSON は1KB以上なら gzip で圧縮して返す（上の仕組み）。
  // 表の入口から同じ相手が短い間に何度も取りに来たら断る（自分用の入口からの要求は数えない）。
  const stampListFetches = new Map();
  const STAMP_LIST_FETCH_LIMIT = 30;          // 1分あたり
  app.get('/api/public/stamp-list', (req, res) => {
    if (!wsManager || typeof wsManager.getStampListSnapshot !== 'function') {
      return res.status(503).json({ success: false, error: 'スタンプ一覧を用意できません' });
    }
    if (req.fromPublicEntrance) {
      const now = Date.now();
      const key = req.ip || '';
      const recent = (stampListFetches.get(key) || []).filter(time => now - time < 60 * 1000);
      if (recent.length >= STAMP_LIST_FETCH_LIMIT) {
        stampListFetches.set(key, recent);
        res.setHeader('Retry-After', '10');
        return res.status(429).json({ success: false, error: '一覧の取得が多すぎます。少し待ってください' });
      }
      recent.push(now);
      stampListFetches.set(key, recent);
      if (stampListFetches.size > 5000) {
        for (const [ip, times] of stampListFetches) if (!times.some(time => now - time < 60 * 1000)) stampListFetches.delete(ip);
      }
    }
    try {
      const snapshot = wsManager.getStampListSnapshot();
      res.setHeader('Cache-Control', 'no-store');
      if (typeof req.query.have === 'string' && req.query.have === snapshot.version) {
        return res.json({ success: true, version: snapshot.version, unchanged: true });
      }
      res.json({ success: true, ...snapshot });
    } catch (error) {
      res.status(500).json({ success: false, error: 'スタンプ一覧を用意できません' });
    }
  });

  // ラウドネスマップ取得（動画スタンプの LUFS 計測値）
  app.get('/api/stamps/loudness', async (req, res) => {
    try {
      const stamps = stampManager ? stampManager.getStamps() : [];
      const loudness = {};
      stamps.forEach((stamp) => {
        if (stamp && typeof stamp.loudnessLufs === 'number' && stamp.url) {
          loudness[stamp.url] = stamp.loudnessLufs;
        }
      });
      res.json({ success: true, loudness });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // ★ P1-A: レガシーな POST /api/stamps と DELETE /api/stamps/:stampId は削除した。
  // どちらもレンダラーから一切呼ばれていない（grep 確認済み）うえ、StampManager の
  // 一覧・stamp-list.json・ブロードキャストを迂回するため、
  //   POST   = 任意のローカルファイルを /stamps/ へコピーし孤立ファイルを生む
  //   DELETE = ファイルだけ消して一覧にゴースト条目を残す
  // という状態不整合の製造機だった。追加・削除は WebSocket の
  // stamp-add-local / stamp-add / stamp-delete（StampManager 経由で一覧同期）のみを
  // 正経路とする。GET /api/stamps と /api/stamps/loudness は overlay.js が使うため維持。

  // ===== スタンプ設定 API =====

  // スタンプ設定取得
  app.get('/api/stamp-config', (req, res) => {
    if (!stampConfig) {
      return res.status(500).json({ success: false, error: 'スタンプ設定が利用できません' });
    }
    
    res.json({
      success: true,
      config: isLocalRequest(req) ? stampConfig.getAll() : (({ discordPassword, discordServerPasswords, ...config }) => config)(stampConfig.getAll())
    });
  });

  // ファイルサイズ上限を設定
  app.post('/api/stamp-config/max-file-size', async (req, res) => {
    try {
      if (!stampConfig) {
        throw new Error('スタンプ設定が利用できません');
      }
      
      const { sizeMB } = req.body;
      await stampConfig.setMaxFileSize(sizeMB);
      
      res.json({
        success: true,
        maxFileSize: stampConfig.config.maxFileSize
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  // 最大スタンプ数を設定
  app.post('/api/stamp-config/max-stamp-count', async (req, res) => {
    try {
      if (!stampConfig) {
        throw new Error('スタンプ設定が利用できません');
      }
      
      const { count } = req.body;
      await stampConfig.setMaxStampCount(count);
      
      res.json({
        success: true,
        maxStampCount: stampConfig.config.maxStampCount
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  // リスナーのスタンプ追加権限を設定
  app.post('/api/stamp-config/listener-permission', async (req, res) => {
    try {
      if (!stampConfig) {
        throw new Error('スタンプ設定が利用できません');
      }
      
      const { permission } = req.body;
      await stampConfig.setListenerAddPermission(permission);
      
      res.json({
        success: true,
        listenerAddPermission: stampConfig.config.listenerAddPermission
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  // 許可するDiscordサーバーを追加
  app.post('/api/stamp-config/discord-server', async (req, res) => {
    try {
      if (!stampConfig) {
        throw new Error('スタンプ設定が利用できません');
      }
      
      const { serverId, password } = req.body;
      await stampConfig.addAllowedDiscordServer(serverId, password);
      
      res.json({
        success: true,
        allowedDiscordServerIds: stampConfig.config.allowedDiscordServerIds
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  // 許可するDiscordサーバーを削除
  app.delete('/api/stamp-config/discord-server/:serverId', async (req, res) => {
    try {
      if (!stampConfig) {
        throw new Error('スタンプ設定が利用できません');
      }
      
      const { serverId } = req.params;
      await stampConfig.removeAllowedDiscordServer(serverId);
      
      res.json({
        success: true,
        allowedDiscordServerIds: stampConfig.config.allowedDiscordServerIds
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

 // すべての設定をまとめて保存
  app.post('/api/stamp-config/save-all', async (req, res) => {
    try {
      if (!stampConfig) {
        throw new Error('スタンプ設定が利用できません');
      }

      // ★ P1堅牢化: 無検証の直接代入をやめ、StampConfig.applySaveAllFields() で
      // 型・範囲を検証してから保存する（maxStampCount:"unlimited" のような
      // 型崩れが実データに入るのを防ぐ）。未知のキーは無視される。
      // UIの「無制限」(maxStampCount:'unlimited') は 0 へ正規化して保存する。
      const config = await stampConfig.applySaveAllFields(req.body || {});

      res.json({
        success: true,
        config
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });
  // ===== プロフィール設定 API =====
  
  // プロフィール設定取得
  app.get('/api/profile-config', async (req, res) => {
    if (!profileConfig) {
      return res.status(500).json({ success: false, error: 'プロフィール設定が利用できません' });
    }

    const config = profileConfig.getPublic();
    const photo = config?.profile?.photo;
    if (imageStore.isImageDataUrl(photo)) {
      try {
        const stored = await imageStore.maybeStoreImage({
          value: photo,
          imageDir: CONFIG.SERVER.IMAGE_DIR,
          publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
          baseName: 'profile-photo',
          maxBytes: 500 * 1024
        });
        if (stored.updated) {
          config.profile.photo = stored.value;
          await profileConfig.save();
        }
      } catch (error) {
        console.error('[ROUTES] プロフィール画像の移行に失敗:', error);
      }
    }
    
    res.json({
      success: true,
      config
    });
  });
  
  // プロフィール設定保存
  app.post('/api/profile-config', async (req, res) => {
    try {
      if (!profileConfig) {
        throw new Error('プロフィール設定が利用できません');
      }

      const payload = req.body;
      if (payload?.profile?.photo) {
        const stored = await imageStore.maybeStoreImage({
          value: payload.profile.photo,
          imageDir: CONFIG.SERVER.IMAGE_DIR,
          publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
          baseName: 'profile-photo',
          maxBytes: 500 * 1024
        });
        payload.profile.photo = stored.value;
      }

      await profileConfig.update(payload);
      wsManager?.topicGacha?.setEnabled(profileConfig.getAll().features?.topics === true);
      
      res.json({
        success: true,
        config: profileConfig.getAll()
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  // BANリスト取得（ローカルのみ）
  app.get('/api/profile-config/ban-list', (req, res) => {
    if (!profileConfig) {
      return res.status(500).json({ success: false, error: 'プロフィール設定が利用できません' });
    }
    if (!isLocalRequest(req)) {
      return res.status(403).json({ success: false, message: 'ローカル接続のみ利用できます' });
    }

    res.json({
      success: true,
      bannedIps: profileConfig.getBannedIps()
    });
  });

  // BANリスト追加（ローカルのみ）
  app.post('/api/profile-config/ban-list', async (req, res) => {
    try {
      if (!profileConfig) {
        throw new Error('プロフィール設定が利用できません');
      }
      if (!isLocalRequest(req)) {
        return res.status(403).json({ success: false, message: 'ローカル接続のみ利用できます' });
      }
      const ip = req.body?.ip || '';
      await profileConfig.addBannedIp(ip);
      if (wsManager && typeof wsManager.disconnectClientsByIp === 'function') {
        wsManager.disconnectClientsByIp(ip);
      }
      res.json({
        success: true,
        bannedIps: profileConfig.getBannedIps()
      });
    } catch (error) {
      res.status(400).json({ success: false, message: error.message });
    }
  });

  // BANリスト削除（ローカルのみ）
  app.delete('/api/profile-config/ban-list/:ip', async (req, res) => {
    try {
      if (!profileConfig) {
        throw new Error('プロフィール設定が利用できません');
      }
      if (!isLocalRequest(req)) {
        return res.status(403).json({ success: false, message: 'ローカル接続のみ利用できます' });
      }
      await profileConfig.removeBannedIp(req.params.ip || '');
      res.json({
        success: true,
        bannedIps: profileConfig.getBannedIps()
      });
    } catch (error) {
      res.status(400).json({ success: false, message: error.message });
    }
  });

  // ===== おひねり設定 API =====

  app.get('/api/ohinerimaki-config', async (req, res) => {
    if (!ohinerimakiConfig) {
      return res.status(500).json({ success: false, error: 'おひねり設定が利用できません' });
    }

    const config = ohinerimakiConfig.getConfig();
    const qrImage = config?.links?.qrImage;
    if (imageStore.isImageDataUrl(qrImage)) {
      try {
        const stored = await imageStore.maybeStoreImage({
          value: qrImage,
          imageDir: CONFIG.SERVER.IMAGE_DIR,
          publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
          baseName: 'ohinerimaki-qr',
          maxBytes: 500 * 1024
        });
        if (stored.updated) {
          config.links.qrImage = stored.value;
          await ohinerimakiConfig.updateConfig({ links: { qrImage: stored.value } });
        }
      } catch (error) {
        console.error('[ROUTES] おひねりQR画像の移行に失敗:', error);
      }
    }

    res.json({
      success: true,
      config
    });
  });

  app.post('/api/ohinerimaki-config', async (req, res) => {
    try {
      if (!ohinerimakiConfig) {
        throw new Error('おひねり設定が利用できません');
      }
      if (!isLocalRequest(req)) {
        return res.status(403).json({ success: false, error: 'ローカル接続のみ変更できます' });
      }

      const payload = req.body;
      if (payload?.links?.qrImage) {
        const stored = await imageStore.maybeStoreImage({
          value: payload.links.qrImage,
          imageDir: CONFIG.SERVER.IMAGE_DIR,
          publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
          baseName: 'ohinerimaki-qr',
          maxBytes: 500 * 1024
        });
        payload.links.qrImage = stored.value;
      }

      await ohinerimakiConfig.updateConfig(payload);

      res.json({
        success: true,
        config: ohinerimakiConfig.getConfig()
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  app.get('/api/ohinerimaki-notifications', (req, res) => {
    if (!isLocalRequest(req)) return res.sendStatus(403);
    if (!ohinerimakiConfig) {
      return res.status(500).json({ success: false, error: 'おひねり通知が利用できません' });
    }

    res.json({
      success: true,
      notifications: ohinerimakiConfig.getNotifications()
    });
  });

  app.post('/api/ohinerimaki-notifications/delete', async (req, res) => {
    try {
      if (!ohinerimakiConfig) {
        throw new Error('おひねり通知が利用できません');
      }

      const { id } = req.body;
      if (!id) {
        throw new Error('id が指定されていません');
      }

      const deleted = await ohinerimakiConfig.deleteNotification(id);
      res.json({
        success: true,
        deleted
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  // ===== Vcast API =====

  app.get('/api/vcast-config', async (req, res) => {
    if (!vcastConfig) {
      return res.status(500).json({ success: false, error: 'Vcast設定が利用できません' });
    }

    const config = vcastConfig.getAll();
    const avatarImage = config?.avatarImage;
    if (imageStore.isImageDataUrl(avatarImage)) {
      try {
        const stored = await imageStore.maybeStoreImage({
          value: avatarImage,
          imageDir: CONFIG.SERVER.IMAGE_DIR,
          publicBasePath: CONFIG.SERVER.IMAGE_PUBLIC_PATH,
          baseName: 'vcast-avatar',
          maxBytes: 100 * 1024 * 1024
        });
        if (stored.updated) {
          config.avatarImage = stored.value;
          await vcastConfig.save();
        }
      } catch (error) {
        console.error('[ROUTES] Vcastアバター画像の移行に失敗:', error);
      }
    }

    res.json({
      success: true,
      config
    });
  });

  app.post('/api/vcast-config', async (req, res) => {
    try {
      if (!vcastConfig) {
        throw new Error('Vcast設定が利用できません');
      }

      if (!isLocalRequest(req)) {
        return res.status(403).json({ success: false, error: 'Vcast設定はlocalhost限定です' });
      }
      await require('./vcast-expression-store').update(vcastConfig, req.body, CONFIG.SERVER);
      res.json({
        success: true,
        config: vcastConfig.getAll()
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  app.get('/api/vcast-state', (req, res) => {
    if (!vcastState) {
      return res.status(500).json({ success: false, error: 'Vcast状態が利用できません' });
    }

    res.json({
      success: true,
      state: vcastState.getState()
    });
  });
  
  // ===== ヘルスチェック =====
  
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      version: '1.0.0'
    });
  });

  console.log('? APIルートを設定しました');
}

module.exports = setupRoutes;

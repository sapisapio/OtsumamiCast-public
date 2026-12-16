const fs = require('fs');
const path = require('path');
// ★ 既存だが未使用だった URLValidator を実際のシンクで使う（hostname 完全一致検証）
const URLValidator = require('./url-validator');
const { safeErrorMessage, clampText } = require('./public-safety');
const { importStampCastBackup } = require('./stamp-cast-import');

function applyStampHandlers(manager) {
  // IPCで認証した本体の登録要求だけを、既存の追加処理へ通す。
  // 通信クライアントとしては登録しないため、配信開始やリスナーの入室条件に影響しない。
  const appRequests = new WeakSet();
  const canAddAsHost = (ws) => appRequests.has(ws) || manager.clients.get(ws)?.role === 'host';
  manager.getAppStampList = () => ({ stamps: manager.stampManager.getStamps(), categories: manager.stampConfig?.getCategories() || [] });
  manager.addStampFromApp = async (kind, input) => {
    if (!['file', 'discord'].includes(kind) || !input || typeof input !== 'object') throw new Error('登録方法が不正です');
    if (!manager.stampHandler || !manager.stampManager) throw new Error('スタンプ機能を準備できませんでした');
    if (kind === 'file' && (typeof input.filename !== 'string' || input.filename.length > 255 || typeof input.fileData !== 'string'
      || input.fileData.length > 100 * 1024 * 1024)) throw new Error('ファイルの情報が不正か、大きすぎます');
    if (kind === 'discord' && (typeof input.url !== 'string' || input.url.length > 8192)) throw new Error('URLが不正です');
    const messages = [];
    const request = { readyState: 1, _socket: { remoteAddress: '127.0.0.1' }, send: (text) => messages.push(JSON.parse(text)) };
    appRequests.add(request);
    try {
      if (kind === 'file') await manager.handleStampAddLocal(request, { filename: input.filename, fileData: input.fileData });
      else await manager.handleStampAdd(request, { url: input.url });
      const failure = messages.find((item) => item.type === 'error');
      if (failure) throw new Error(failure.message);
      return manager.getAppStampList();
    } finally { appRequests.delete(request); }
  };

  const DOWNLOAD_LIMIT = {
    windowMs: 5 * 60 * 1000
  };

  // ★ P2-C: スタンプ追加の直列化キュー。重複検出（findBySourceUrl /
  // findByContentHash）は「検査→保存」の TOCTOU があり、同一内容の同時追加が
  // 両方検出を通過して重複登録され得た。URL追加・ローカル追加を同一の
  // Promise チェーンで直列化し、前の追加が一覧へ登録し終えてから次に進む。
  manager._stampAddQueue = Promise.resolve();
  function serializeStampAdd(impl) {
    return function (ws, message) {
      const task = manager._stampAddQueue.then(() => impl.call(this, ws, message));
      manager._stampAddQueue = task.then(() => {}, () => {});
      return task;
    };
  }

  manager.importStampCastBackup = serializeStampAdd(async function (backup, progress) {
    try {
      return await importStampCastBackup(backup, this, progress);
    } finally {
      await this.broadcastStampList();
    }
  });

  // フォルダに残る旧スタンプを本体の操作でのみ復元し、通常の登録と同じ順番待ちに入れる。
  manager.importAppStampFolder = serializeStampAdd(async function () {
    const { stampHandler, stampManager, stampConfig } = this;
    if (!stampHandler || !stampManager || !stampConfig) throw new Error('スタンプ機能を準備できませんでした');
    const { orphanFiles } = await stampHandler.collectOrphanFiles(stampManager.getKnownFileSet());
    orphanFiles.sort();
    const result = { added: 0, skipped: 0, failed: 0, limited: 0 };
    const videoIds = [];

    try {
      for (const filename of orphanFiles) {
        if (stampManager.getStampById(path.parse(filename).name)) {
          result.skipped++;
          continue;
        }
        if (stampConfig.isStampCountLimitReached(stampManager.getStampCount())) {
          result.limited++;
          continue;
        }
        let stamp;
        try {
          stamp = await stampHandler.readExistingStamp(filename);
        } catch (error) {
          result.failed++;
          console.warn('[スタンプ一括追加]', filename, error.message);
          continue;
        }

        await stampManager.addStamp(stamp);
        result.added++;
        if (stamp.isVideo) videoIds.push(stamp.id);
      }
    } finally {
      // 保存できた分は、後続の保存に失敗しても一覧へ反映する。
      if (result.added) await this.broadcastStampList();
      if (shouldMeasureLoudness()) videoIds.forEach(queueLoudnessMeasure);
    }
    return result;
  });

  // ★ P2-G: カテゴリ一括操作のターゲット解決。message.categories（配列）と
  // 旧クライアントの message.category（単一）の両方を受け付け、設定上の
  // カテゴリ定義で検証して無効IDを除去する。
  function resolveCategoryTargets(message) {
    const requested = Array.isArray(message?.categories)
      ? message.categories
      : (message?.category !== undefined ? [message.category] : []);
    const validIds = new Set((manager.stampConfig?.getCategories() || []).map((c) => c.id));
    return [...new Set(requested.filter((id) => typeof id === 'string' && validIds.has(id)))];
  }

  function getStampAddLimit() {
    const value = manager.stampConfig?.config?.maxStampAddsPer5Min;
    return Number.isInteger(value) && value >= 0 ? value : 5;
  }

  function checkDownloadRateLimit(ws) {
    const max = getStampAddLimit();
    if (max === 0) return true; // 無制限

    const now = Date.now();
    const ip = manager.normalizeAddress(ws?._socket?.remoteAddress) || 'unknown';

    // 接続し直して制限を回避できないようIP単位で記録する。
    for (const [storedIp, timestamps] of manager.stampDownloadRateLimit.entries()) {
      const active = timestamps.filter((timestamp) => now - timestamp < DOWNLOAD_LIMIT.windowMs);
      if (active.length) manager.stampDownloadRateLimit.set(storedIp, active);
      else manager.stampDownloadRateLimit.delete(storedIp);
    }

    const history = manager.stampDownloadRateLimit.get(ip) || [];
    const recent = history.filter((timestamp) => now - timestamp < DOWNLOAD_LIMIT.windowMs);
    if (recent.length >= max) {
      manager.stampDownloadRateLimit.set(ip, recent);
      return false;
    }
    recent.push(now);
    manager.stampDownloadRateLimit.set(ip, recent);
    return true;
  }

  function normalizeStampPath(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
    const trimmed = rawUrl.trim();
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

  function extractStampId(rawUrl) {
    const normalizedPath = normalizeStampPath(rawUrl);
    const match = normalizedPath.match(/^\/stamps\/(.+)$/);
    if (!match) return '';
    return path.basename(match[1], path.extname(match[1]));
  }

  function extractStampIdsFromUrls(urls) {
    const list = Array.isArray(urls) ? urls : [urls];
    return [...new Set(list.map((url) => extractStampId(url)).filter(Boolean))];
  }

  // ★ P0セキュリティ: スタンプ送信の filename が実在する /stamps/ のスタンプか検証する。
  // これによりリスナーが任意の外部URL（トラッキングピクセル等）を
  // ホストのオーバーレイに描画させることを防ぐ。
  // ★ P2性能: 全件 some() 走査 → urlインデックスで O(1)。
  function registeredStampPath(filename) {
    if (typeof filename !== 'string' || filename.length > 2048) return null;
    const pathname = normalizeStampPath(filename);
    if (!/^\/stamps\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(pathname) || pathname.includes('..')) return null;
    const stamp = manager.stampManager?.findByUrl?.(pathname);
    return stamp && stamp.enabled !== false ? pathname : null;
  }

  manager.handleStamp = async function handleStamp(ws, message) {
    // 絶対URLで届いた場合も、登録済みのローカルパスだけを中継する。
    const filename = registeredStampPath(message.payload?.filename);
    if (!filename) {
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプとして登録されていないファイルは送信できません'
      });
      return;
    }

    // ★ P1: 全体中継レートの上限（0 = 無制限）。多人数の同時連打で
    // ホストのオーバーレイが埋まるのを防ぐ。
    const globalLimit = Number(this.stampConfig?.config?.maxStampBroadcastsPerMinute ?? 120);
    // ★ -1 = 表示停止（UIスライダー0）。設定中はリスナー送信スタンプを全拒否する
    //（0 は従来どおり無制限 = 既存設定の互換性維持。ホストのローカル表示はここを通らない）
    if (Number.isFinite(globalLimit) && globalLimit < 0) {
      this.sendTo(ws, {
        type: 'error',
        message: '現在ホストの設定によりスタンプの表示が停止されています'
      });
      return;
    }
    if (Number.isFinite(globalLimit) && globalLimit > 0) {
      const now = Date.now();
      if (!Array.isArray(this.stampBroadcastWindow)) this.stampBroadcastWindow = [];
      this.stampBroadcastWindow = this.stampBroadcastWindow.filter((t) => now - t < 60000);
      if (this.stampBroadcastWindow.length >= globalLimit) {
        this.sendTo(ws, {
          type: 'error',
          message: `スタンプが混雑しています（1分間${globalLimit}回の上限）。少し置いてから再度お試しください`
        });
        return;
      }
      this.stampBroadcastWindow.push(now);
    }

    // ★ P1: 使用履歴のディスク保存は中継を待たせない（broadcast 優先）
    const usedStamp = this.stampManager.updateStampUsage(filename);

    // ★ P2-F: 送信者自身へ自分のスタンプをエコーしない（旧クライアントは
    // 'stamp' を host ロールでしか処理しないため従来無害だが、viewer 数×連打時の
    // 無駄な帯域を削減）。送信者の履歴更新は上の updateStampUsage で既に完了済み。
    // 中継するのは確かめたファイル名だけ（リスナーが足した項目は、配信者の画面へ渡さない）
    this.broadcast({
      type: 'stamp',
      payload: { filename },
      timestamp: Date.now()
    }, ws);

    if (usedStamp) {
      this.broadcast({
        type: 'stamp-used',
        url: usedStamp.url,
        lastUsedAt: usedStamp.lastUsedAt
      });
    }
  };

  // ホストはスタンプをローカル表示するため、履歴だけサーバーへ記録する。
  manager.handleStampUsage = async function handleStampUsage(ws, message) {
    const clientInfo = this.clients.get(ws);
    if (clientInfo?.role !== 'host' || !this.stampManager) return;

    const filename = message?.payload?.filename;
    if (!filename) return;

    const usedStamp = this.stampManager.updateStampUsage(filename);
    if (!usedStamp) return;

    this.broadcast({
      type: 'stamp-used',
      url: usedStamp.url,
      lastUsedAt: usedStamp.lastUsedAt
    });
  };

  // ★ P2-C: 実装本体（serializeStampAdd で直列化して登録する）
  async function stampAddLocalImpl(ws, message) {
    console.log('  ローカルスタンプ追加リクエスト:', message.filename);

    if (!this.stampHandler || !this.stampManager) {
      console.error('? StampHandlerまたはStampManagerが設定されていません');
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプ機能が利用できません'
      });
      return;
    }

    const clientInfo = this.clients.get(ws);
    if (!this.isTrustedClient(ws?._socket?.remoteAddress)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'この操作はローカルネットワークからのみ許可されています'
      });
      return;
    }

    if (!canAddAsHost(ws)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプ追加はホストのみ許可されています'
      });
      return;
    }

    try {
      const maxFileSizeMB = this.stampConfig?.config?.maxFileSize || 50;
      const maxBytes = maxFileSizeMB * 1024 * 1024;

      // ★ P2: 重複追加検出 — 同一内容（Base64ハッシュ）が既にあれば
      // 保存・サムネイル生成をスキップして既存を返す。
      let contentHash = null;
      try {
        const base64ForHash = String(message.fileData || '').replace(/^data:(image|video)\/\w+;base64,/, '');
        if (base64ForHash) {
          contentHash = require('crypto').createHash('sha256').update(base64ForHash).digest('hex');
          const existing = this.stampManager.findByContentHash(contentHash);
          if (existing) {
            console.log('  重複追加スキップ（同一内容のスタンプ済み）:', existing.id);
            // type:'error' + code（旧クライアントでも表示される汎用チャネル）
            this.sendTo(ws, {
              type: 'error',
              code: 'stamp-duplicate',
              message: 'このスタンプは既に追加済みです',
              stampId: existing.id
            });
            return;
          }
        }
      } catch (e) {
        // 検出自体の失敗で追加をブロックしない
        console.error('内容重複チェック失敗（続行）:', e);
        contentHash = null;
      }

      const stampInfo = await this.stampHandler.addStampFromBase64(
        message.filename,
        message.fileData,
        maxBytes
      );

      // ★ P2-D: addStamp が失敗した場合（上限到達・ID衝突）は、保存済みファイルと
      // サムネイルを残さない（従来ローカル追加経路には失敗時後始末が無かった）
      let registered = false;
      try {
        await this.stampManager.addStamp({
          id: stampInfo.id,
          url: stampInfo.url,
          thumbUrl: stampInfo.thumbUrl,
          staticThumbUrl: stampInfo.staticThumbUrl,
          label: '',
          addedBy: 'host',
          enabled: true,
          createdAt: stampInfo.createdAt,
          lastUsedAt: 0,
          sourceUrl: null,
          contentHash,
          category: [],
        });
        registered = true;
      } finally {
        if (!registered) {
          await this.stampHandler.cleanupStampArtifacts(
            stampInfo.id,
            path.join(this.stampHandler.stampDir, stampInfo.filename)
          ).catch(() => {});
        }
      }

      console.log('? スタンプ追加成功:', stampInfo.filename);

      await this.broadcastStampList();

      // 均一化を「ffmpeg で計測」にしているときだけ、1件ずつ順番に計測する
      if (stampInfo.isVideo && shouldMeasureLoudness()) {
        queueLoudnessMeasure(stampInfo.id);
      }
    } catch (error) {
      console.error('? スタンプ追加失敗:', error);
      this.sendTo(ws, {
        type: 'error',
        message: `スタンプ追加失敗: ${error.message}`
      });
    }
  }
  manager.handleStampAddLocal = serializeStampAdd(stampAddLocalImpl);

  // ★ P2-C: 実装本体（serializeStampAdd で直列化して登録する）
  async function stampAddImpl(ws, message) {
    console.log('  URLスタンプ追加リクエスト:', clampText(message.url, 300));

    const clientInfo = this.clients.get(ws);
    const isHost = canAddAsHost(ws);
    const canListenerAdd = this.stampConfig
      ? this.stampConfig.canListenerAddStamp(
        'discord',
        message.serverId || null,
        message.password || null
      )
      : false;

    if (!isHost && !canListenerAdd) {
      console.log('? スタンプ追加拒否: リスナーの追加は許可されていません');
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプ追加はホストのみ許可されています'
      });
      return;
    }

    if (!this.stampHandler || !this.stampManager) {
      console.error('? StampHandlerまたはStampManagerが設定されていません');
      return;
    }

    const discordUrl = message.url;

    // ★ 修正: startsWith プレフィックス検査 → URLValidator.isDiscordCDNUrl へ差し替え。
    // 従来は 'https://cdn.discordapp.com/' 文字列一致に依存しており、
    // 末尾スラッシュの脱落でサフィックスホスト（cdn.discordapp.com.evil.com）を
    // 通す構造上のリスクと、URLValidator（url-validator.js、hostname===照合）が
    // 存在するのにどこからも使われていない二重管理があった。
    // また message.url が文字列以外の場合 startsWith が TypeError を投げ、
    // dispatch 側で握り潰されてクライアントにエラーが返らない経路もあった。
    // 判定結果は従来の許可集合と等価（両CDNホスト・https・文字列必須）で、
    // ポート付き（cdn.discordapp.com:443）等の正規URLも正しく通る。
    if (
      typeof discordUrl !== 'string' ||
      !URLValidator.isDiscordCDNUrl(discordUrl)
    ) {
      console.warn('?? 非対応URL:', clampText(discordUrl, 300));
      this.sendTo(ws, {
        type: 'error',
        message: 'Discord CDNのURLのみ対応しています'
      });
      return;
    }

    // ★ P2: 重複追加検出 — 同じアセット（host+pathname。?ex=等の
    // 期限・署名クエリは無視）が既にあればダウンロードせず既存を返す。
    try {
      const existing = this.stampManager.findBySourceUrl(discordUrl);
      if (existing) {
        console.log('  重複追加スキップ（同一URLのスタンプ済み）:', existing.id);
        // ★ 修正: type:'error' + code で送る。
        // リスナー側のアプリは各自インストール版（この修正が入っていない旧
        // renderer.js）であるため、未知の type は無視されてトーストが出ない。
        // 旧クライアントでも alert として表示され、新クライアントでは code を
        // 見てトーストにフォールバックする。
        this.sendTo(ws, {
          type: 'error',
          code: 'stamp-duplicate',
          message: 'このスタンプは既に追加済みです',
          stampId: existing.id
        });
        return;
      }
    } catch (e) {
      // 検出自体の失敗で追加をブロックしない
      console.error('重複チェック失敗（続行）:', e);
    }

    // ホストの一括整理を妨げず、外部リスナーの追加だけを制限する。
    if (!isHost && !checkDownloadRateLimit(ws)) {
      this.sendTo(ws, {
        type: 'error',
        message: `スタンプ追加は5分間に${getStampAddLimit()}件までです。時間をおいて試してください`
      });
      return;
    }

    // ★ P0/⑦: Date.now() 発番だと同一ミリ秒の同時追加でID衝突（先勝ちファイルが
    // 上書きされる）ため、ランダムサフィックス付きを発番する。
    // ★ P1: try の外で宣言し、どの失敗経路でもクリーンアップできるようにする。
    const stampId = require('./stamp-handler').generateStampId();

    try {
      const maxBytes = (this.stampConfig?.config?.maxFileSize || 50) * 1024 * 1024;
      const stampInfo = await this.stampHandler.addStampFromDiscord(discordUrl, stampId, maxBytes);

      let registered = false;
      try {
        if (this.stampConfig) {
          const maxFileSize = this.stampConfig.config.maxFileSize || 50;
          if (!this.stampConfig.isFileSizeValid(stampInfo.fileSizeBytes)) {
            // ★ P1: 実保存先は StampHandler.stampDir（パッケージ版は userData/stamps）。
            // public/stamps 固定だと孤立ファイルが残っていたため、実パスから削除する。
            // サムネイルもまとめて掃除する。
            await this.stampHandler.cleanupStampArtifacts(
              stampInfo.id,
              path.join(this.stampHandler.stampDir, stampInfo.filename)
            );

            this.sendTo(ws, {
              type: 'error',
              message: `ファイルサイズが大きすぎます（最大: ${maxFileSize}MB）`
            });
            return;
          }
        }

        await this.stampManager.addStamp({
          id: stampInfo.id,
          url: stampInfo.url,
          thumbUrl: stampInfo.thumbUrl,
          staticThumbUrl: stampInfo.staticThumbUrl,
          label: '',
          addedBy: isHost ? 'host' : 'viewer',
          enabled: true,
          createdAt: stampInfo.createdAt,
          lastUsedAt: 0,
          sourceUrl: discordUrl,
          category: [],
        });
        registered = true;
      } finally {
        // ★ P1: 上限到達・登録エラー等で一覧に入らなかった場合、
        // ダウンロード済みファイルとサムネイルを残さない
        if (!registered) {
          await this.stampHandler.cleanupStampArtifacts(stampInfo.id).catch(() => {});
        }
      }

      console.log('? Discord URLからスタンプ追加成功:', stampInfo.filename);

      await this.broadcastStampList();

      // 均一化を「ffmpeg で計測」にしているときだけ、1件ずつ順番に計測する
      if (stampInfo.isVideo && shouldMeasureLoudness()) {
        queueLoudnessMeasure(stampInfo.id);
      }
    } catch (error) {
      console.error('? Discord URLスタンプ追加失敗:', error);
      // ★ P1: addStampFromDiscord 自体の失敗（DL中断・メタデータ失敗）でも
      // 途中まで作成したファイルとサムネイルを残さない
      await this.stampHandler.cleanupStampArtifacts(stampId).catch(() => {});
      this.sendTo(ws, {
        type: 'error',
        // リスナーへは、フォルダの場所などが分かる文を返さない
        message: `スタンプ追加失敗: ${isHost ? error.message : safeErrorMessage(error, '保存できませんでした')}`
      });
    }
  }
  manager.handleStampAdd = serializeStampAdd(stampAddImpl);

  manager.handleStampReorder = async function handleStampReorder(ws, message) {
    console.log('  スタンプ並び替えリクエスト');

    if (!this.stampManager) return;
    if (!this.isTrustedClient(ws?._socket?.remoteAddress)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'この操作はローカルネットワークからのみ許可されています'
      });
      return;
    }

    if (this.clients.get(ws)?.role !== 'host') {
      this.sendTo(ws, {
        type: 'error',
        message: 'ホストのみ実行可能です'
      });
      return;
    }

    try {
      await this.stampManager.reorderStamps(message.urls);
      await this.broadcastStampList();
    } catch (error) {
      console.error('? スタンプ並び替え失敗:', error);
    }
  };

  // ---------- カテゴリ：付け外し・移動（誰でも）／作る・消す（配信者と、許可されたリスナー） ----------
  // リスナーが1回で付け外しできるスタンプは100件まで（配信者は今までどおり2000件まで）
  const LISTENER_CATEGORY_BATCH = 100;
  const HOST_CATEGORY_BATCH = 2000;

  manager.getCategoryHistory = async function getCategoryHistory() {
    if (this._categoryHistory) return this._categoryHistory;
    const StampCategoryHistory = require('./stamp-category-history');
    const dir = this.stampConfig?.configPath ? path.dirname(this.stampConfig.configPath) : null;
    if (!dir) return null;
    const history = new StampCategoryHistory(path.join(dir, 'stamp-category-history.json'));
    try { await history.load(); } catch (error) { console.error('カテゴリの履歴を読めませんでした:', error.message); }
    this._categoryHistory = history;
    return history;
  };

  function actorOf(ws) {
    const role = manager.clients.get(ws)?.role;
    const ip = ws?._socket?.remoteAddress || '';
    return { by: role === 'host' ? 'host' : 'viewer', ip };
  }

  async function recordCategoryChange(ws, entry) {
    try {
      const history = await manager.getCategoryHistory();
      if (!history) return null;
      const actor = actorOf(ws);
      const item = await history.record({ ...entry, by: actor.by, who: actor.by === 'viewer' ? history.whoMark(actor.ip) : '' });
      // した本人にだけ、元に戻せるように履歴の番号を返す
      if (item) manager.sendTo(ws, { type: 'stamp-category-recorded', id: item.id, entry: summarizeEntry(item) });
      return item;
    } catch (error) {
      console.error('カテゴリの履歴を残せませんでした:', error.message);
      return null;
    }
  }

  function summarizeEntry(entry) {
    const out = { id: entry.id, at: entry.at, type: entry.type, by: entry.by, who: entry.who || '', undone: !!entry.undone };
    if (entry.type === 'change') out.changes = entry.changes.map((c) => ({ op: c.op, category: c.category, count: c.urls.length }));
    if (entry.category) out.category = entry.category;
    if (entry.label !== undefined) out.label = entry.label;
    if (entry.from !== undefined) { out.from = entry.from; out.to = entry.to; }
    if (Array.isArray(entry.urls)) out.count = entry.urls.length;
    return out;
  }

  function checkCategoryBatch(ws, message) {
    const role = manager.clients.get(ws)?.role;
    const limit = role === 'host' ? HOST_CATEGORY_BATCH : LISTENER_CATEGORY_BATCH;
    return ['host', 'viewer'].includes(role) &&
      Array.isArray(message.urls) && message.urls.length > 0 && message.urls.length <= limit &&
      message.urls.every((url) => typeof url === 'string' && url.length <= 2048) &&
      manager.checkRateLimit(ws, 'category', 60);
  }

  manager.handleStampCategoryAdd = async function handleStampCategoryAdd(ws, message) {
    // ★ P2-G: categories（配列）一括対応。旧クライアントの category（単一）も従来どおり。
    // 複数カテゴリを1メッセージで受けても broadcastStampList は1回だけ。
    const targets = resolveCategoryTargets(message);
    if (!targets.length || !checkCategoryBatch(ws, message)) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリ操作が許可されていません' });
      return;
    }
    console.log(' カテゴリ追加:', targets.join(','));

    if (!this.stampManager) return;

    try {
      const changes = [];
      for (const categoryId of targets) {
        const urls = await this.stampManager.addCategoryToStamps(message.urls, categoryId);
        changes.push({ op: 'add', category: categoryId, urls: Array.isArray(urls) ? urls : [] });
      }
      await recordCategoryChange(ws, { type: 'change', changes });
      await this.broadcastStampList();
    } catch (error) {
      console.error('カテゴリ追加失敗:', error);
    }
  };

  manager.handleStampCategoryRemove = async function handleStampCategoryRemove(ws, message) {
    // ★ P2-G: categories（配列）一括対応（追加側と同様）
    const targets = resolveCategoryTargets(message);
    if (!targets.length || !checkCategoryBatch(ws, message)) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリ操作が許可されていません' });
      return;
    }
    console.log(' カテゴリ除去:', targets.join(','));

    if (!this.stampManager) return;

    try {
      const changes = [];
      for (const categoryId of targets) {
        const urls = await this.stampManager.removeCategoryFromStamps(message.urls, categoryId);
        changes.push({ op: 'remove', category: categoryId, urls: Array.isArray(urls) ? urls : [] });
      }
      await recordCategoryChange(ws, { type: 'change', changes });
      await this.broadcastStampList();
    } catch (error) {
      console.error('カテゴリ除去失敗:', error);
    }
  };

  // 移動：from から外して to に付ける（1つの操作として履歴に残す）
  manager.handleStampCategoryMove = async function handleStampCategoryMove(ws, message) {
    const [from] = resolveCategoryTargets({ category: message.from });
    const [to] = resolveCategoryTargets({ category: message.to });
    if (!from || !to || from === to || !checkCategoryBatch(ws, message)) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリ操作が許可されていません' });
      return;
    }
    if (!this.stampManager) return;
    try {
      const removed = await this.stampManager.removeCategoryFromStamps(message.urls, from);
      const added = await this.stampManager.addCategoryToStamps(message.urls, to);
      await recordCategoryChange(ws, { type: 'change', changes: [
        { op: 'remove', category: from, urls: Array.isArray(removed) ? removed : [] },
        { op: 'add', category: to, urls: Array.isArray(added) ? added : [] }
      ] });
      await this.broadcastStampList();
    } catch (error) {
      console.error('カテゴリ移動失敗:', error);
    }
  };

  // 名前を変える（配信者だけ）
  manager.handleStampCategoryRename = async function handleStampCategoryRename(ws, message) {
    if (this.clients.get(ws)?.role !== 'host' || !this.stampConfig) {
      this.sendTo(ws, { type: 'error', message: 'ホストのみ実行可能です' });
      return;
    }
    try {
      const before = await this.stampConfig.renameCategory(message.id, message.label);
      const after = this.stampConfig.getCategories().find((c) => c.id === message.id)?.label;
      await recordCategoryChange(ws, { type: 'rename', category: message.id, from: before, to: after });
      await this.broadcastStampList();
    } catch (error) {
      this.sendTo(ws, { type: 'error', message: `カテゴリの名前を変えられませんでした: ${safeErrorMessage(error)}` });
    }
  };

  // 履歴の一覧（配信者だけ）
  manager.handleStampCategoryHistory = async function handleStampCategoryHistory(ws) {
    if (this.clients.get(ws)?.role !== 'host') return;
    const history = await this.getCategoryHistory();
    this.sendTo(ws, { type: 'stamp-category-history', entries: history ? history.list().map(summarizeEntry) : [] });
  };

  // 1つの操作を逆にする（今あるカテゴリとスタンプに対してだけ）
  async function undoEntry(entry) {
    const config = manager.stampConfig;
    const stamps = manager.stampManager;
    const exists = (id) => config.getCategories().some((c) => c.id === id);
    if (entry.type === 'change') {
      for (const change of entry.changes.slice().reverse()) {
        if (!exists(change.category)) continue;
        if (change.op === 'add') await stamps.removeCategoryFromStamps(change.urls, change.category);
        else await stamps.addCategoryToStamps(change.urls, change.category);
      }
    } else if (entry.type === 'create') {
      if (exists(entry.category)) {
        await config.deleteCategory(entry.category);
        await stamps.removeCategoryFromAllStamps(entry.category);
      }
    } else if (entry.type === 'delete') {
      if (!exists(entry.category)) await config.addCategory(entry.category, entry.label, { index: entry.index, restoring: true });
      if (Array.isArray(entry.urls) && entry.urls.length) await stamps.addCategoryToStamps(entry.urls, entry.category);
    } else if (entry.type === 'rename') {
      if (exists(entry.category)) await config.renameCategory(entry.category, entry.from, { restoring: true });
    }
  }

  // 元に戻す：配信者は「この操作」または「この時点まで（それより新しいものを全部）」。
  // リスナーは、自分がした直近5分の操作だけ戻せる。
  manager.handleStampCategoryUndo = async function handleStampCategoryUndo(ws, message) {
    const role = this.clients.get(ws)?.role;
    if (!['host', 'viewer'].includes(role) || !this.stampConfig || !this.stampManager ||
        typeof message.id !== 'string' || !this.checkRateLimit(ws, 'category-undo', 20)) {
      this.sendTo(ws, { type: 'error', message: '元に戻せませんでした' });
      return;
    }
    const history = await this.getCategoryHistory();
    const target = history?.find(message.id);
    if (!target) {
      this.sendTo(ws, { type: 'error', message: '履歴が見つかりません' });
      return;
    }
    if (role !== 'host') {
      const mine = target.by === 'viewer' && target.who === history.whoMark(ws?._socket?.remoteAddress || '');
      if (!mine || Date.now() - target.at > 5 * 60 * 1000 || message.until) {
        this.sendTo(ws, { type: 'error', message: '元に戻せるのは、自分がした直近5分の操作だけです' });
        return;
      }
    }
    const entries = message.until && role === 'host'
      ? history.entries.slice(history.entries.indexOf(target)).filter((entry) => !entry.undone).reverse()
      : (target.undone ? [] : [target]);
    try {
      for (const entry of entries) await undoEntry(entry);
      await history.markUndone(entries.map((entry) => entry.id));
      this.sendTo(ws, { type: 'stamp-category-undone', ids: entries.map((entry) => entry.id) });
      if (role === 'host') await this.handleStampCategoryHistory(ws);
      await this.broadcastStampList();
    } catch (error) {
      console.error('元に戻す処理に失敗:', error);
      this.sendTo(ws, { type: 'error', message: `元に戻せませんでした: ${safeErrorMessage(error)}` });
    }
  };

  manager.handleStampDelete = async function handleStampDelete(ws, message) {
    console.log(' ? スタンプ削除リクエスト');

    if (!this.stampHandler || !this.stampManager) {
      console.error('? StampHandlerまたはStampManagerが設定されていません');
      return;
    }
    if (!this.isTrustedClient(ws?._socket?.remoteAddress)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'この操作はローカルネットワークからのみ許可されています'
      });
      return;
    }

    if (this.clients.get(ws)?.role !== 'host') {
      this.sendTo(ws, {
        type: 'error',
        message: 'ホストのみ実行可能です'
      });
      return;
    }

    try {
      const urls = Array.isArray(message.urls) ? message.urls : [message.urls];

      for (const url of urls) {
        const stampId = extractStampId(url);
        if (stampId) {
          try {
            await this.stampHandler.deleteStamp(stampId);
          } catch (e) {
            console.error('ファイル削除失敗:', stampId, e);
          }
        }
      }

      await this.stampManager.deleteStamps(urls);

      await this.broadcastStampList();
    } catch (error) {
      console.error('? スタンプ削除失敗:', error);
      this.sendTo(ws, {
        type: 'error',
        message: `スタンプ削除失敗: ${error.message}`
      });
    }
  };

  manager.handleStampThumbRegenerateAll = async function handleStampThumbRegenerateAll(ws) {
    console.log('   サムネイル全件再生成リクエスト');

    if (!this.stampHandler || !this.stampManager) {
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプ機能が利用できません'
      });
      return;
    }
    if (!this.isTrustedClient(ws?._socket?.remoteAddress)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'この操作はローカルネットワークからのみ許可されています'
      });
      return;
    }
    if (this.clients.get(ws)?.role !== 'host') {
      this.sendTo(ws, {
        type: 'error',
        message: 'ホストのみ実行可能です'
      });
      return;
    }

    try {
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-progress',
        scope: 'all',
        status: 'start',
        current: 0,
        total: 0
      });

      const result = await this.stampHandler.regenerateAllThumbnails((progress) => {
        this.sendTo(ws, {
          type: 'stamp-thumb-regenerate-progress',
          scope: 'all',
          status: 'progress',
          ...progress
        });
      });
      const thumbsById = (result.regenerated || []).reduce((acc, item) => {
        if (item && item.stampId && item.thumbUrl) {
          acc[item.stampId] = {
            thumbUrl: item.thumbUrl,
            staticThumbUrl: item.staticThumbUrl
          };
        }
        return acc;
      }, {});
      await this.stampManager.updateThumbnailUrlsByIds(thumbsById);
      const updatedIds = Object.keys(thumbsById);
      await this.stampManager.touchThumbnailUpdatedAtByIds(updatedIds);
      await this.broadcastStampList();
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-progress',
        scope: 'all',
        status: 'done',
        current: result.total,
        total: result.total,
        successCount: result.successCount,
        failCount: result.failCount
      });
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-result',
        scope: 'all',
        ...result
      });
    } catch (error) {
      console.error('? サムネイル全件再生成失敗:', error);
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-progress',
        scope: 'all',
        status: 'done',
        current: 0,
        total: 0,
        successCount: 0,
        failCount: 0
      });
      this.sendTo(ws, {
        type: 'error',
        message: `サムネイル再生成に失敗しました: ${error.message}`
      });
    }
  };

  manager.handleStampThumbRegenerateSelected = async function handleStampThumbRegenerateSelected(ws, message) {
    console.log('   サムネイル選択再生成リクエスト');

    if (!this.stampHandler || !this.stampManager) {
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプ機能が利用できません'
      });
      return;
    }
    if (!this.isTrustedClient(ws?._socket?.remoteAddress)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'この操作はローカルネットワークからのみ許可されています'
      });
      return;
    }
    if (this.clients.get(ws)?.role !== 'host') {
      this.sendTo(ws, {
        type: 'error',
        message: 'ホストのみ実行可能です'
      });
      return;
    }

    const stampIds = extractStampIdsFromUrls(message.urls || []);
    if (!stampIds.length) {
      this.sendTo(ws, {
        type: 'error',
        message: '再生成対象のスタンプが選択されていません'
      });
      return;
    }

    try {
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-progress',
        scope: 'selected',
        status: 'start',
        current: 0,
        total: stampIds.length
      });

      const result = await this.stampHandler.regenerateThumbnailsByIds(stampIds, (progress) => {
        this.sendTo(ws, {
          type: 'stamp-thumb-regenerate-progress',
          scope: 'selected',
          status: 'progress',
          ...progress
        });
      });
      const thumbsById = (result.regenerated || []).reduce((acc, item) => {
        if (item && item.stampId && item.thumbUrl) {
          acc[item.stampId] = {
            thumbUrl: item.thumbUrl,
            staticThumbUrl: item.staticThumbUrl
          };
        }
        return acc;
      }, {});
      await this.stampManager.updateThumbnailUrlsByIds(thumbsById);
      await this.stampManager.touchThumbnailUpdatedAtByIds(Object.keys(thumbsById));
      await this.broadcastStampList();
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-progress',
        scope: 'selected',
        status: 'done',
        current: result.total,
        total: result.total,
        successCount: result.successCount,
        failCount: result.failCount
      });
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-result',
        scope: 'selected',
        ...result
      });
    } catch (error) {
      console.error('? サムネイル選択再生成失敗:', error);
      this.sendTo(ws, {
        type: 'stamp-thumb-regenerate-progress',
        scope: 'selected',
        status: 'done',
        current: 0,
        total: stampIds.length,
        successCount: 0,
        failCount: stampIds.length
      });
      this.sendTo(ws, {
        type: 'error',
        message: `サムネイル再生成に失敗しました: ${error.message}`
      });
    }
  };

  // 追加時のラウドネス計測は ffmpeg で動画全体を読む（1件最大3分）。
  // 動画スタンプが続けて追加されても同時に走らせず、1件ずつ処理する。
  manager._loudnessQueue = Promise.resolve();
  function shouldMeasureLoudness() {
    const config = manager.stampConfig?.config || {};
    return !!config.videoStampNormalize && config.videoStampNormalizeMode === 'ffmpeg';
  }
  function queueLoudnessMeasure(stampId) {
    const task = manager._loudnessQueue.then(() => manager.measureAndSaveLoudness(stampId));
    manager._loudnessQueue = task.catch((error) => console.error('追加時ラウドネス計測失敗:', error));
    return task;
  }
  manager.queueLoudnessMeasure = queueLoudnessMeasure;

  manager.measureAndSaveLoudness = async function measureAndSaveLoudness(stampId) {
    if (!this.stampHandler || !this.stampManager || !stampId) return;
    const lufs = await this.stampHandler.measureLoudnessByStampId(stampId);
    if (lufs === null) return;
    await this.stampManager.updateLoudnessByIds({ [stampId]: lufs });
    await this.broadcastStampList();
  };

  manager.handleStampLoudnessMeasureAll = async function handleStampLoudnessMeasureAll(ws) {
    console.log('   ラウドネス一括計測リクエスト');

    if (!this.stampHandler || !this.stampManager) {
      this.sendTo(ws, {
        type: 'error',
        message: 'スタンプ機能が利用できません'
      });
      return;
    }
    if (!this.isTrustedClient(ws?._socket?.remoteAddress)) {
      this.sendTo(ws, {
        type: 'error',
        message: 'この操作はローカルネットワークからのみ許可されています'
      });
      return;
    }
    if (this.clients.get(ws)?.role !== 'host') {
      this.sendTo(ws, {
        type: 'error',
        message: 'ホストのみ実行可能です'
      });
      return;
    }

    try {
      this.sendTo(ws, {
        type: 'stamp-loudness-progress',
        scope: 'all',
        status: 'start',
        current: 0,
        total: 0
      });

      const result = await this.stampHandler.measureAllLoudness((progress) => {
        this.sendTo(ws, {
          type: 'stamp-loudness-progress',
          scope: 'all',
          status: 'progress',
          ...progress
        });
      });

      await this.stampManager.updateLoudnessByIds(result.loudnessById);
      await this.broadcastStampList();

      this.sendTo(ws, {
        type: 'stamp-loudness-progress',
        scope: 'all',
        status: 'done',
        current: result.total,
        total: result.total,
        successCount: result.successCount,
        failCount: result.failCount
      });
      this.sendTo(ws, {
        type: 'stamp-loudness-result',
        scope: 'all',
        total: result.total,
        successCount: result.successCount,
        failCount: result.failCount
      });
    } catch (error) {
      console.error('ラウドネス一括計測失敗:', error);
      this.sendTo(ws, {
        type: 'stamp-loudness-progress',
        scope: 'all',
        status: 'done',
        current: 0,
        total: 0,
        successCount: 0,
        failCount: 0
      });
      this.sendTo(ws, {
        type: 'error',
        message: `ラウドネス一括計測に失敗しました: ${error.message}`
      });
    }
  };

  // 一覧の版。起動ごとの印を混ぜ、起動し直して番号が0に戻っても、前の起動の一覧と
  // 取り違えないようにする。カテゴリ定義の変化も版に含める。
  const bootMark = require('crypto').randomBytes(4).toString('hex');
  manager.getStampListVersion = function getStampListVersion() {
    const listVersion = this.stampManager?.getBroadcastVersion?.() ?? 0;
    const categories = JSON.stringify(this.stampConfig ? this.stampConfig.getCategories() : []);
    let hash = 5381;
    for (let i = 0; i < categories.length; i += 1) hash = ((hash * 33) ^ categories.charCodeAt(i)) >>> 0;
    return `${bootMark}.${listVersion}.${hash.toString(36)}`;
  };
  // /api/public/stamp-list が返す中身（getStamps は送ってよい項目だけに絞ってある）
  manager.getStampListSnapshot = function getStampListSnapshot() {
    return {
      version: this.getStampListVersion(),
      stamps: this.stampManager ? this.stampManager.getStamps() : [],
      categories: this.stampConfig ? this.stampConfig.getCategories() : []
    };
  };

  /**
   * スタンプ一覧ブロードキャスト（変更検出・圧縮配信）
   */
  manager.broadcastStampList = async function broadcastStampList() {
    if (!this.stampManager) return;

    try {
      const categories = this.stampConfig ? this.stampConfig.getCategories() : [];

      // ★ P2性能: 直前の配信からスタンプリスト（version）とカテゴリ定義が
      // 変わっていなければ再配信しない（数百KB×接続数の重複送信を抑制）。
      // version は save()/構造変更で必ず上がるので「変更後に送らない」は起きない。
      // カテゴリ定義のみ変更（カテゴリ追加/削除）も signature に含めて取りこぼし防止。
      const listVersion = typeof this.stampManager.getBroadcastVersion === 'function'
        ? this.stampManager.getBroadcastVersion()
        : null;
      let categorySignature = null;
      try {
        categorySignature = JSON.stringify(categories);
      } catch (e) {
        categorySignature = null;
      }
      if (listVersion !== null && categorySignature !== null &&
          this._lastStampListBroadcastVersion === listVersion &&
          this._lastStampListBroadcastCategories === categorySignature) {
        console.log('  スタンプリスト配信スキップ（変更なし）');
        return;
      }

      const stamps = this.stampManager.getStamps();

      // 新しい画面には「一覧が変わった」の小さな知らせだけを送り、一覧そのものは
      // 画面が /api/public/stamp-list から圧縮して取りに来る。知らせに対応していない
      // 古い画面（開いたままのもの）には、今までどおり一覧をまるごと送る。
      const notice = { type: 'stamp-list-changed', version: this.getStampListVersion() };
      let fullPayload = null;
      this.clients.forEach((clientInfo, ws) => {
        if (clientInfo.role === 'poll-viewer' || !this.canSend(ws)) return;
        if (clientInfo.stampListNotice) { ws.send(JSON.stringify(notice)); return; }
        fullPayload ??= JSON.stringify({ type: 'stamp-list', stamps, categories });
        ws.send(fullPayload);
      });

      if (listVersion !== null) this._lastStampListBroadcastVersion = listVersion;
      if (categorySignature !== null) this._lastStampListBroadcastCategories = categorySignature;
      console.log(`  スタンプリスト送信: ${stamps.length}件`);
    } catch (error) {
      console.error('? スタンプリスト送信失敗:', error);
    }
  };

  manager.handleStampCategoryDefAdd = async function handleStampCategoryDefAdd(ws, message) {
    console.log(' カテゴリ定義追加リクエスト:', message.id, message.label);

    if (!this.stampConfig) {
      this.sendTo(ws, { type: 'error', message: '設定が利用できません' });
      return;
    }
    const role = this.clients.get(ws)?.role;
    const permission = this.stampConfig.config?.listenerCategoryPermission;
    const listenerAllowed = role === 'viewer' && ['create', 'both'].includes(permission);
    if (role !== 'host' && !listenerAllowed) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリを作れるのは配信者だけです' });
      return;
    }
    // リスナーは1分に3個まで
    if (role !== 'host' && !this.checkRateLimit(ws, 'category-create', 3)) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリを作るのは少し待ってからにしてください' });
      return;
    }
    const urls = Array.isArray(message.urls) ? message.urls : [];
    const batch = role === 'host' ? HOST_CATEGORY_BATCH : LISTENER_CATEGORY_BATCH;
    if (urls.length > batch || !urls.every((url) => typeof url === 'string' && url.length <= 2048)) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリ操作が許可されていません' });
      return;
    }

    try {
      // ID は配信者の古い画面だけが送ってくる。リスナーの分は必ず自動で付ける
      const created = await this.stampConfig.addCategory(role === 'host' ? message.id : null, message.label);
      const added = urls.length && this.stampManager ? await this.stampManager.addCategoryToStamps(urls, created.id) : [];
      await recordCategoryChange(ws, { type: 'create', category: created.id, label: created.label, urls: Array.isArray(added) ? added : [] });
      await this.broadcastStampList();
    } catch (error) {
      console.error('カテゴリ追加失敗:', error.message);
      this.sendTo(ws, { type: 'error', message: `カテゴリを作れませんでした: ${safeErrorMessage(error)}` });
    }
  };

  manager.handleStampCategoryDelete = async function handleStampCategoryDelete(ws, message) {
    console.log(' カテゴリ削除リクエスト:', message.id);

    if (!this.stampConfig) {
      this.sendTo(ws, { type: 'error', message: '設定が利用できません' });
      return;
    }
    const role = this.clients.get(ws)?.role;
    const listenerAllowed = role === 'viewer' && this.stampConfig.config?.listenerCategoryPermission === 'both';
    if (role !== 'host' && !listenerAllowed) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリを消せるのは配信者だけです' });
      return;
    }
    // リスナーは1分に3個まで
    if (role !== 'host' && !this.checkRateLimit(ws, 'category-delete', 3)) {
      this.sendTo(ws, { type: 'error', message: 'カテゴリを消すのは少し待ってからにしてください' });
      return;
    }

    try {
      const removed = await this.stampConfig.deleteCategory(message.id);
      if (!removed) return;
      const urls = this.stampManager ? await this.stampManager.removeCategoryFromAllStamps(message.id) : [];
      // 消したカテゴリと、入っていたスタンプを履歴に残す（元に戻せるように）
      await recordCategoryChange(ws, { type: 'delete', category: removed.id, label: removed.label, index: removed.index, urls: Array.isArray(urls) ? urls : [] });
      await this.broadcastStampList();
    } catch (error) {
      console.error('カテゴリ削除失敗:', error);
      this.sendTo(ws, { type: 'error', message: `カテゴリを消せませんでした: ${safeErrorMessage(error)}` });
    }
  };
}

module.exports = applyStampHandlers;

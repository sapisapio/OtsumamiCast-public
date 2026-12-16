const WebSocket = require('ws');
const applyStampHandlers = require('./websocket-stamp-handlers');
const applyExtraHandlers = require('./websocket-extra-handlers');

// ★ P1-B: メッセージサイズの事前ガード（JSON.parse 前）。
// ws の maxPayload は既定 100MiB で、従来はロール・種別の判定前に巨大フレームを
// 丸ごと受信し JSON.parse していたため、viewer ロールでも 100MB 級のメッセージを
// 連打すればサーバーのメモリ/CPUを消費できた（parse 前段に安価な関門が無かった）。
//
// 設計（正当フローを実測追跡した上で設定）:
// - リモート（localhost 以外）の正当クライアントが送る最大メッセージは
//   カテゴリ一括/削除の URL 配列（最大2000件 ≒ 80KB）。=> 256KB をリモート上限とする。
// - 巨大メッセージは localhost 専用経路のみ正当（ホスト権限は localhost 限定付与）:
//     stamp-add-local      … Base64 ファイル本体（maxFileSize 50MB → Base64 約67MB）
//     profile-config-updated … ホストのみ送信可（内容自体はサーバー側で再取得し無視）
//   => localhost からのこの2種だけに限り約100MiB（ws 実装上限と同等）まで許容する。
//   それ以外の種別・非localhost の超過は parse 前に破棄し、汎用 error チャネルで
//   通知する（接続は閉じない。再接続で回数をリセットできるため切断は抑止にならない）。
const REMOTE_MAX_MESSAGE_BYTES = 256 * 1024;
const LOCAL_MAX_MESSAGE_BYTES = 100 * 1024 * 1024;
const LOCAL_LARGE_MESSAGE_TYPES = new Set(['stamp-add-local', 'profile-config-updated']);
// 表の入口（外から誰でも繋がる）の接続数の上限。同じ家・同じ携帯回線から複数人が来ることも
// あるので、1つのアドレスあたりは少し余裕を持たせる
const MAX_CONNECTIONS_PER_ADDRESS = 10;
const MAX_PUBLIC_CONNECTIONS = 300;
const MAX_PUBLIC_SEND_BACKLOG = 4 * 1024 * 1024;
// 表の入口の1接続が1秒に送れる数（遊びの操作をすべて同時に使っても届かない数）。超えた分は読まずに捨てる
const MAX_PUBLIC_MESSAGES_PER_SECOND = 150;
// 参加（join / register）は、つなぐたびにスタンプ一覧などをまとめて返すので、1分に送れる数を絞る
const MAX_JOINS_PER_MINUTE = 10;
const { clampText } = require('./public-safety');

/**
 * JSON.parse せずに種別だけ Peek する。先頭 1KB を正規表現で探すだけで、
 * 送信側（本アプリのレンダラー）は全て type を先頭近くのキーとして送信する。
 * @param {Buffer|string} data
 * @returns {string|null} 種別。読めなければ null（巨大メッセージでは破棄側へ倒す）
 */
function peekMessageType(data) {
  try {
    const head = Buffer.isBuffer(data)
      ? data.subarray(0, 1024).toString('utf8')
      : String(data).slice(0, 1024);
    const match = head.match(/"type"\s*:\s*"([^"]{1,40})"/);
    return match ? match[1] : null;
  } catch (error) {
    return null;
  }
}

class WebSocketManager {
  constructor(
    server,
    stampHandler = null,
    stampManager = null,
    stampConfig = null,
    profileConfig = null,
    ohinerimakiConfig = null,
    vcastConfig = null,
    vcastState = null
  ) {
    // permessage-deflate（圧縮）は使わない。圧縮は送受信の両方向に効くため、
    // リスナーが 90KB 程度の圧縮データを送るだけで、サーバーは maxPayload（100MiB）
    // 近くまで展開してから受け取ってしまう（約1000倍）。サイズの関門（handleMessage）は
    // 受け取った後にしか動かないので、配信中にメモリを食いつぶされる。
    // スタンプ一覧の配信量が増える分は、変更が無ければ配信しない仕組みで抑えている。
    // 表の入口（リスナー）と自分用の入口（配信者の画面）の両方から受ける。どちらから来たかを
    // ws.entrance に記録し、配信者（host）は自分用の入口から来た接続にしか許さない
    // 1通の大きさの上限は、入口ごとに受け取る前に効かせる（上限を超えた時点で切断し、
    // それ以上は読み込まない）。表の入口はリスナー用なので小さく、自分用の入口は
    // スタンプの追加（ファイルを送る）があるので大きくする
    this.wss = new WebSocket.Server({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: LOCAL_MAX_MESSAGE_BYTES
    });
    this.publicWss = new WebSocket.Server({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: REMOTE_MAX_MESSAGE_BYTES
    });
    if (server) this.attach(server, 'public');
    this.clients = new Map(); // ws -> { role, videoId, ... }
    this.stampHandler = stampHandler; // StampHandlerインスタンス
    this.stampManager = stampManager; // StampManagerインスタンス
    this.stampConfig = stampConfig; // StampConfigインスタンス
    this.profileConfig = profileConfig;
    this.ohinerimakiConfig = ohinerimakiConfig;
    this.vcastConfig = vcastConfig;
    this.vcastState = vcastState;
    // ★ 動画キュー管理
    this.ohinerimakiRateLimit = new Map(); // IP -> timestamp
    this.rateLimits = new Map(); // ws -> { type: [timestamps] }
    this.stampDownloadRateLimit = new Map(); // IP -> [timestamps]
    this.vcastControl = new (require('./vcast-control'))(this);
    this.listenerAvatars = new (require('./listener-avatars'))(this);
    this.drawing = new (require('./drawing-room').DrawingRoom)(this);
    this.replyLottery = new (require('./reply-lottery').ReplyLottery)(this);
    this.replySlot = new (require('./reply-slot').ReplySlot)(this);
    this.replyPet = new (require('./reply-pet').ReplyPet)(this);
    this.listenerPoll = new (require('./listener-poll').ListenerPoll)(this);
    this.matching = new (require('./matching').Matching)(this);
    this.videoRequest = new (require('./video-request').VideoRequest)(this);
    this.topicGacha = new (require('./topic-gacha').TopicGacha)(this);
    this.breakNotice = new (require('./break-notice').BreakNotice)(this);
    this.expedition = new (require('./expedition').Expedition)(this);
    applyStampHandlers(this);
    applyExtraHandlers(this);
    this.setupWebSocket();
    this.setupOhinerimakiCleanup();
  }

  /**
   * HTTP サーバーの WebSocket 接続をこの管理へつなぐ
   * @param {import('http').Server} server
   * @param {'public'|'local'} entrance 表の入口か、自分用の入口か
   */
  attach(server, entrance) {
    // 自分用の入口が無い構成（テストや、サーバーだけを動かすとき）では、表の入口から配信者も繋ぐため大きいまま
    const upgrader = () => (entrance === 'public' && this.hasLocalEntrance ? this.publicWss : this.wss);
    server.on('upgrade', (request, socket, head) => {
      if (entrance === 'public') {
        const refusal = this.publicConnectionRefusal(this.normalizeAddress(socket.remoteAddress));
        if (refusal) {
          console.warn(`⛔ 接続を断りました (${refusal}): ${this.normalizeAddress(socket.remoteAddress)}`);
          // HTTP の改行は CR LF（\r\n）。断る理由（429 / 503）を返してから切る
          const CRLF = String.fromCharCode(13, 10);
          socket.write(['HTTP/1.1 ' + refusal, 'Connection: close', 'Content-Length: 0', '', ''].join(CRLF));
          socket.destroy();
          return;
        }
      }
      upgrader().handleUpgrade(request, socket, head, (ws) => {
        ws.entrance = entrance;
        this.wss.emit('connection', ws, request);
      });
    });
  }

  /**
   * 表の入口に、これ以上繋がせてよいか。だめなら断るときの HTTP の状態（例: '429 Too Many Requests'）
   * @param {string} address 繋いできた相手のアドレス
   */
  publicConnectionRefusal(address) {
    let total = 0;
    let same = 0;
    for (const ws of this.clients.keys()) {
      if (ws.entrance !== 'public' || ws.readyState === WebSocket.CLOSED) continue;
      total += 1;
      if (this.normalizeAddress(ws._socket?.remoteAddress) === address) same += 1;
    }
    if (total >= MAX_PUBLIC_CONNECTIONS) return '503 Service Unavailable';
    if (same >= MAX_CONNECTIONS_PER_ADDRESS) return '429 Too Many Requests';
    return null;
  }

  /**
   * WebSocket接続処理
   */
  setupWebSocket() {
    this.wss.on('connection', (ws, request) => {
      // 接続を拒否した直後も通信エラーを受け止める。登録済みの接続の後片付けは close にまとめる。
      ws.on('error', error => console.warn('WebSocket通信エラー:', error.code || '通信が切断されました'));
      // ★ M1対策 (2026-10-26): Host ヘッダがループバックリテラルでなければ
      // 何を Origin で送られようともホスト権限の前提 (hostOriginAllowed) を
      // false にする。DNSリボーディングでは Host と Origin が同じ攻撃者
      // ドメインで揃うため、従来は「Origin == http://<Host>」検査だけでは
      // 突破された（ソケットIPは 127.0.0.1 になり canAssignHost も通過する）。
      ws.hostOriginAllowed = require('../config/app-settings').isLocalHostHeader(request.headers.host)
        && (!request.headers.origin || request.headers.origin === `http://${request.headers.host}`);
      const remoteAddress = ws?._socket?.remoteAddress || '';
      const normalizedIp = this.normalizeAddress(remoteAddress);
      if (this.profileConfig?.isIpBanned(normalizedIp)) {
        console.log(`⛔ BANされたIPからの接続を拒否: ${normalizedIp}`);
        this.sendTo(ws, {
          type: 'banned',
          message: 'ホストによりBANされています'
        });
        ws.close(1008, 'banned');
        return;
      }

      console.log('🔌 新しいクライアントが接続しました');

      // クライアント情報を初期化
      this.clients.set(ws, {
        role: null,
        videoId: null,
        connectedAt: new Date()
      });

      // メッセージ受信
      ws.on('message', (data) => {
        this.handleMessage(ws, data);
      });

      // 切断処理
      ws.on('close', () => {
        console.log('🔌 クライアントが切断しました');
        const wasHost = this.clients.get(ws)?.role === 'host';
        this.clients.delete(ws);
        this.vcastControl.disconnect(ws);
        this.listenerAvatars.disconnect(ws);
        this.matching.disconnect(ws);
        this.drawing.disconnect(ws);
        this.replyLottery.refresh();this.replySlot.refresh();this.replyPet.refresh();
        if (wasHost) {
          this.videoRequest.refreshHosting();
          this.matching.refreshHosting();
          this.topicGacha.refreshHosting();
          this.broadcast({ type: 'roomClosed' });
        }
        this.rateLimits.delete(ws);
      });

    });

    console.log('✅ WebSocketサーバーを起動しました');
  }

  /**
   * メッセージ処理
   * @param {WebSocket} ws - 送信元のWebSocket
   * @param {Buffer} data - 受信データ
   */
  async handleMessage(ws, data) {
    // ★ P1-B: JSON.parse より前のサイズ関門（種別・送信元に応じる）。
    // 詳細はファイル先頭の定数定義のコメント参照。
    const byteLength = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
    if (byteLength > REMOTE_MAX_MESSAGE_BYTES) {
      // 大きいものを受け取れるのは、配信者の画面（自分用の入口。無い構成ではこのPCから）だけ
      const isLocal = ws.entrance === 'local' || (!this.hasLocalEntrance && this.isLocalhost(ws?._socket?.remoteAddress));
      const oversizedType = isLocal ? peekMessageType(data) : null;
      if (
        !isLocal ||
        byteLength > LOCAL_MAX_MESSAGE_BYTES ||
        !LOCAL_LARGE_MESSAGE_TYPES.has(oversizedType)
      ) {
        console.warn(
          `⚠️ 巨大メッセージ破棄 (${byteLength} bytes, type=${oversizedType || 'unknown'}, ` +
          `local=${isLocal}) from ${this.normalizeAddress(ws?._socket?.remoteAddress) || 'unknown'}`
        );
        this.sendTo(ws, {
          type: 'error',
          message: 'メッセージが大きすぎるため破棄しました'
        });
        return;
      }
    }

    if (ws.entrance === 'public' && !this.acceptPublicMessage(ws)) return;

    try {
      const message = JSON.parse(data.toString());
      if (!message || typeof message !== 'object' || typeof message.type !== 'string') return;
      const clientInfo = this.clients.get(ws);
      // 配信外の投票専用接続は、投票以外の要求を扱わない。
      if (clientInfo?.role === 'poll-viewer' || clientInfo?.role === null && message.type === 'listener-poll' && message.action === 'state') {
        if (message.type === 'listener-poll') {
          clientInfo.role = 'poll-viewer';
          this.listenerPoll.handle(ws, message);
        }
        return;
      }
      if (!['join', 'register'].includes(message.type) && !['host', 'viewer'].includes(clientInfo?.role)) return;
      if (['join', 'register'].includes(message.type) && !this.checkRateLimit(ws, 'join', MAX_JOINS_PER_MINUTE)) {
        this.sendTo(ws, { type: 'error', message: '送信が速すぎます' });
        return;
      }

      if(!['vcast-control','listener-avatar','drawing','reply-lottery','reply-slot','reply-pet','listener-poll','matching','topic-gacha','expedition','break-notice','video-request'].includes(message.type))console.log(`📨 受信: ${message.type}`);

      const rateLimitTypeMap = {
        stamp: 'stamp',
        comment: 'comment',
        'video-request': 'videoRequest',
        // 返事が大きい・保存が伴うものも、1分に送れる数を絞る
        'request-profile-config': 'profile',
        'vcast-reaction': 'reaction',
        'ohinerimaki-bell': 'bell'
      };

      const rateLimitConfig = {
        stamp: 60,
        comment: 60,
        videoRequest: 20,
        profile: 30,
        reaction: 30,
        bell: 10
      };

      const rateLimitType = rateLimitTypeMap[message.type];
      if (rateLimitType) {
        const limit = rateLimitConfig[rateLimitType];
        if (!this.checkRateLimit(ws, rateLimitType, limit)) {
          this.sendTo(ws, {
            type: 'error',
            message: '送信が速すぎます'
          });
          return;
        }
      }

      switch (message.type) {
        case 'join':
          // クライアント登録（互換性のため）
          await this.handleJoin(ws, message);
          this.videoRequest.refreshHosting();
          this.matching.refreshHosting();
          this.topicGacha.refreshHosting();
          this.vcastControl.refresh();this.vcastControl.sendState(ws);
          this.listenerAvatars.refresh();this.listenerAvatars.sendState(ws);
          this.drawing.refresh();this.drawing.send(ws,{kind:'meta',...this.drawing.meta()});
          this.replyLottery.refresh();this.replySlot.refresh();this.replyPet.refresh();this.replyLottery.send(ws,{kind:'state',state:this.replyLottery.snapshot()});this.replySlot.send(ws,{kind:'state',state:this.replySlot.snapshot()});this.replyPet.send(ws,{kind:'state',state:this.replyPet.snapshot()});this.listenerPoll.send(ws);this.matching.send(ws);this.videoRequest.send(ws);this.topicGacha.send(ws);this.expedition.send(ws);this.breakNotice.send(ws);
          break;

        case 'register':
          // クライアント登録（新仕様）
          await this.handleRegister(ws, message);
          this.videoRequest.refreshHosting();
          this.matching.refreshHosting();
          this.topicGacha.refreshHosting();
          this.vcastControl.refresh();this.vcastControl.sendState(ws);
          this.listenerAvatars.refresh();this.listenerAvatars.sendState(ws);
          this.drawing.refresh();this.drawing.send(ws,{kind:'meta',...this.drawing.meta()});
          this.replyLottery.refresh();this.replySlot.refresh();this.replyPet.refresh();this.replyLottery.send(ws,{kind:'state',state:this.replyLottery.snapshot()});this.replySlot.send(ws,{kind:'state',state:this.replySlot.snapshot()});this.replyPet.send(ws,{kind:'state',state:this.replyPet.snapshot()});this.listenerPoll.send(ws);this.matching.send(ws);this.videoRequest.send(ws);this.topicGacha.send(ws);this.expedition.send(ws);this.breakNotice.send(ws);
          break;

        case 'stamp':
          // スタンプ送信
          await this.handleStamp(ws, message);
          break;

        case 'stamp-usage':
          // ホストがローカル表示したスタンプの使用履歴
          await this.handleStampUsage(ws, message);
          break;

        case 'stamp-add-local':
          // ローカルスタンプ追加
          await this.handleStampAddLocal(ws, message);
          break;

        case 'stamp-add':
          // URLスタンプ追加
          await this.handleStampAdd(ws, message);
          break;

        case 'stamp-reorder':
          // スタンプ並び替え
          await this.handleStampReorder(ws, message);
          break;

        case 'stamp-category-add':
          // スタンプにカテゴリ付与
          await this.handleStampCategoryAdd(ws, message);
          break;

        case 'stamp-category-remove':
          // スタンプからカテゴリ除去
          await this.handleStampCategoryRemove(ws, message);
          break;

        case 'stamp-category-def-add':
          // カテゴリ定義追加
          await this.handleStampCategoryDefAdd(ws, message);
          break;

        case 'stamp-category-delete':
          // カテゴリ削除
          await this.handleStampCategoryDelete(ws, message);
          break;

        case 'stamp-category-move':
          // スタンプを別のカテゴリへ移す（外す＋付けるを1つの操作として）
          await this.handleStampCategoryMove(ws, message);
          break;

        case 'stamp-category-rename':
          // カテゴリの名前を変える（配信者だけ）
          await this.handleStampCategoryRename(ws, message);
          break;

        case 'stamp-category-history':
          // カテゴリの操作の履歴（配信者だけ）
          await this.handleStampCategoryHistory(ws, message);
          break;

        case 'stamp-category-undo':
          // 元に戻す
          await this.handleStampCategoryUndo(ws, message);
          break;

        case 'stamp-delete':
          // スタンプ削除
          await this.handleStampDelete(ws, message);
          break;

        case 'stamp-thumb-regenerate-all':
          // 全サムネイル再生成
          await this.handleStampThumbRegenerateAll(ws, message);
          break;

        case 'stamp-thumb-regenerate-selected':
          console.log('   受信: スタンプサムネイル選択再生成');
          await this.handleStampThumbRegenerateSelected(ws, message);
          break;

        case 'stamp-loudness-measure-all':
          console.log('   受信: ラウドネス一括計測');
          await this.handleStampLoudnessMeasureAll(ws);
          break;

        case 'comment':
          // コメント送信
          await this.handleComment(ws, message);
          break;
        case 'ohinerimaki-bell':
          await this.handleOhinerimakiBell(ws, message);
          break;
        case 'ohinerimaki-delete':
          await this.handleOhinerimakiDelete(ws, message);
          break;
        case 'reply-pet':
          this.replyPet.handle(ws,message);
          break;
        case 'reply-slot':
          this.replySlot.handle(ws,message);
          break;
        case 'reply-lottery':
          this.replyLottery.handle(ws,message);
          break;
        case 'video-request':
          await this.videoRequest.handle(ws, message);
          break;
        case 'matching':
          this.matching.handle(ws,message);
          break;
        case 'listener-poll':
          this.listenerPoll.handle(ws,message);
          break;
        case 'topic-gacha':
          this.topicGacha.handle(ws,message);
          break;
        case 'break-notice':
          this.breakNotice.handle(ws,message);
          break;
        case 'expedition':
          this.expedition.handle(ws,message);
          break;
        case 'drawing':
          this.drawing.handle(ws,message);
          break;
        case 'listener-avatar':
          this.listenerAvatars.handle(ws, message);
          break;
        case 'vcast-control':
          this.vcastControl.handle(ws, message);
          break;
        case 'vcast-reaction':
          await this.handleVcastReaction(ws, message);
          break;
        case 'profile-config-updated':
          // プロフィール設定更新
          await this.handleProfileConfigUpdated(ws, message);
          break;
        case 'request-profile-config':
          // プロフィール設定取得
          this.handleProfileConfigRequest(ws);
          break;
        default:
          console.warn(`⚠️ 未知のメッセージタイプ: ${clampText(message.type, 40)}`);
      }
    } catch (error) {
      console.error('❌ メッセージ処理エラー:', error);
    }
  }

  /**
   * 表の入口の接続が、1秒の上限を超えていないか（超えた分は捨てる）
   * @param {WebSocket} ws
   */
  acceptPublicMessage(ws) {
    const now = Date.now();
    const count = ws.publicMessageCount;
    if (!count || now - count.start >= 1000) {
      ws.publicMessageCount = { start: now, count: 1, warned: false };
      return true;
    }
    count.count += 1;
    if (count.count <= MAX_PUBLIC_MESSAGES_PER_SECOND) return true;
    if (!count.warned) {
      count.warned = true;
      console.warn(`⚠️ 送信が多すぎるため捨てました: ${this.normalizeAddress(ws?._socket?.remoteAddress) || 'unknown'}`);
    }
    return false;
  }

  normalizeAddress(remoteAddress) {
    if (!remoteAddress) return '';
    return remoteAddress.startsWith('::ffff:')
      ? remoteAddress.replace('::ffff:', '')
      : remoteAddress;
  }

  disconnectClientsByIp(ip) {
    const target = this.normalizeAddress(ip);
    if (!target) return;
    this.clients.forEach((clientInfo, ws) => {
      const remoteAddress = ws?._socket?.remoteAddress || '';
      const normalizedIp = this.normalizeAddress(remoteAddress);
      if (normalizedIp === target) {
        this.sendTo(ws, {
          type: 'banned',
          message: 'ホストによりBANされています'
        });
        ws.close(1008, 'banned');
      }
    });
  }

  isLocalhost(remoteAddress) {
    const normalized = this.normalizeAddress(remoteAddress);
    return normalized === '127.0.0.1' || normalized === '::1';
  }

  isTrustedClient(remoteAddress) {
    const normalized = this.normalizeAddress(remoteAddress);
    if (this.isLocalhost(normalized)) return true;
    if (normalized.startsWith('10.')) return true;
    if (normalized.startsWith('192.168.')) return true;
    if (normalized.startsWith('172.')) {
      const secondOctet = Number.parseInt(normalized.split('.')[1], 10);
      return secondOctet >= 16 && secondOctet <= 31;
    }
    return false;
  }

  canAssignHost(ws) {
    const remoteAddress = ws?._socket?.remoteAddress;
    // 自分用の入口から来た接続だけが配信者になれる（表の入口からは、このPCからでも不可）
    const localEntrance = ws.entrance === 'local' || !this.hasLocalEntrance;
    if (!localEntrance || !this.isLocalhost(remoteAddress) || ws.hostOriginAllowed === false) {
      console.log(`❌ ホスト権限拒否: ${remoteAddress} からの接続`);
      return { allowed: false, reason: 'untrusted' };
    }

    const existingHost = Array.from(this.clients.entries()).find(
      ([client, info]) => client !== ws && info.role === 'host'
    );

    if (existingHost) {
      console.log('❌ ホスト登録拒否: すでにホストが存在します');
      return { allowed: false, reason: 'already-host' };
    }

    return { allowed: true };
  }

  /**
   * レート制限チェック
   * @param {WebSocket} ws
   * @param {string} type
   * @param {number} maxPerMinute
   * @returns {boolean}
   */
  checkRateLimit(ws, type, maxPerMinute) {
    const now = Date.now();
    const limits = this.rateLimits.get(ws) || {};
    const history = Array.isArray(limits[type]) ? limits[type] : [];
    const recent = history.filter((timestamp) => now - timestamp < 60000);

    if (recent.length >= maxPerMinute) {
      limits[type] = recent;
      this.rateLimits.set(ws, limits);
      return false;
    }

    recent.push(now);
    limits[type] = recent;
    this.rateLimits.set(ws, limits);
    return true;
  }

  /**
   * ホストが存在するか確認
   * @returns {boolean}
   */
  hasHost() {
    return Array.from(this.clients.values()).some((info) => info.role === 'host');
  }

  /**
   * クライアント登録（join: 旧仕様互換）
   */
  async handleJoin(ws, message) {
    const clientInfo = this.clients.get(ws);
    // 部屋の名前は文字列で短いものだけ（ログと返事に使うだけ）
    message.roomId = typeof message.roomId === 'string' ? message.roomId.slice(0, 64) : null;

    if (clientInfo) {
      // 名乗れるのは配信者（host）かリスナー（viewer）だけ。それ以外はリスナーとして扱う
      const requestedRole = message.role === 'host' ? 'host' : 'viewer';

      if (requestedRole === 'viewer') {
        const hasHost = Array.from(this.clients.values()).some(
          (info) => info.role === 'host'
        );
        if (!hasHost) {
          this.sendTo(ws, {
            type: 'error',
            code: 'no-host', // 参加画面は、これを見て自動で繋ぎ直す（知らせの窓は出さない）
            message: 'ホストが開始されていません'
          });
          ws.close();
          return;
        }
      }
      
      // ★ ホスト権限のセキュリティチェック
      if (requestedRole === 'host') {
        const hostCheck = this.canAssignHost(ws);
        if (!hostCheck.allowed) {
          this.sendTo(ws, {
            type: 'error',
            message: hostCheck.reason === 'already-host'
              ? 'すでにホストが存在します'
              : 'ホストになれるのはローカル接続のみです'
          });
          
          // 強制的にviewerに変更
          clientInfo.role = 'viewer';
          clientInfo.roomId = message.roomId;
          
          this.sendTo(ws, {
            type: 'joined',
            role: 'viewer',
            roomId: message.roomId
          });
          
          console.log(`✅ 参加: viewer (強制変更) (部屋: ${message.roomId || 'なし'})`);
          return;
        }
        
      }
      
      // ★ セキュリティチェック通過 or viewer
      clientInfo.role = requestedRole;
      clientInfo.roomId = message.roomId;
      // 一覧の変化を「知らせ」だけで受け取れる画面か（新しい画面だけが名乗る）
      clientInfo.stampListNotice = message.stampListMode === 'notice';
      
      console.log(`✅ 参加: ${requestedRole} (部屋: ${message.roomId || 'なし'})`);
    }

    // 参加確認を返す
    this.sendTo(ws, {
      type: 'joined',
      role: clientInfo.role,
      roomId: message.roomId
    });
    // 配信者が（再び）ホストを始めたことを、繋いだままのリスナーに知らせる（参加画面の表示を戻す）
    if (clientInfo.role === 'host') this.broadcast({ type: 'hostStarted' }, ws);

    // スタンプリストを送信（StampManagerから取得）
    if (this.stampManager) {
      try {
        if (clientInfo?.stampListNotice && typeof this.getStampListVersion === 'function') {
          // 新しい画面：版だけを知らせる。手元の一覧が同じ版なら取りに来ない
          this.sendTo(ws, { type: 'stamp-list-changed', version: this.getStampListVersion() });
        } else {
          const stamps = this.stampManager.getStamps();
          const categories = this.stampConfig ? this.stampConfig.getCategories() : [];
          this.sendTo(ws, {
            type: 'stamp-list',
            stamps: stamps,
            categories: categories
          });
          console.log(`📤 スタンプリスト送信: ${stamps.length}件 (接続時)`);
        }
      } catch (error) {
        console.error('❌ スタンプリスト送信失敗:', error);
      }
    }
    
    // ★ 設定を送信（④: join時と変更時配信で同一の buildStampConfigMessage を使用）
    if (this.stampConfig) {
      try {
        this.sendTo(ws, this.buildStampConfigMessage());
        console.log('⚙️ スタンプ設定送信 (接続時)');
      } catch (error) {
        console.error('❌ スタンプ設定送信失敗:', error);
      }
    }

    if (clientInfo.role === 'host' && this.vcastConfig) {
      this.sendTo(ws, {
        type: 'vcast-config',
        config: this.vcastConfig.getAll()
      });
    }

    if (clientInfo.role === 'host' && this.vcastState) {
      this.sendTo(ws, {
        type: 'vcast-state',
        state: this.vcastState.getState()
      });
    }

    // ★ プロフィール設定を送信（接続時）
    this.handleProfileConfigRequest(ws);
  }

  setupOhinerimakiCleanup() {
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      const THIRTY_MINUTES = 30 * 60 * 1000;
      for (const [ip, timestamp] of this.ohinerimakiRateLimit.entries()) {
        if (now - timestamp > THIRTY_MINUTES) {
          this.ohinerimakiRateLimit.delete(ip);
        }
      }
    }, 60 * 60 * 1000);
  }

  /**
   * クライアント登録
   */
  handleRegister(ws, message) {
    const clientInfo = this.clients.get(ws);
    
    if (clientInfo) {
      let assignedRole = message.role === 'host' ? 'host' : 'viewer';
      let hostCheckReason = null;
      if (message.role === 'host') {
        const hostCheck = this.canAssignHost(ws);
        if (!hostCheck.allowed) {
          assignedRole = 'viewer';
          hostCheckReason = hostCheck.reason;
        }
      }
      if (hostCheckReason) {
        this.sendTo(ws, {
          type: 'error',
          message: hostCheckReason === 'already-host'
            ? 'すでにホストが存在します'
            : 'ホストになれるのはローカル接続のみです'
        });
      }
      clientInfo.role = assignedRole;
      clientInfo.videoId = typeof message.videoId === 'string' ? message.videoId.slice(0, 64) : null;
      
      console.log(`✅ 登録: ${clientInfo.role} (Video: ${message.videoId || 'なし'})`);
    }

    // 登録確認を返す
    this.sendTo(ws, {
      type: 'registered',
      role: clientInfo?.role || null
    });
  }

  /**
   * スタンプ処理
   */
  /**
   * 特定のクライアントにメッセージ送信
   * @param {WebSocket} ws - 送信先
   * @param {object} message - メッセージ
   */
  sendTo(ws, message) {
    if (this.canSend(ws)) ws.send(JSON.stringify(message));
  }

  canSend(ws) {
    if (ws.readyState !== WebSocket.OPEN) return false;
    if (ws.entrance !== 'public' || ws.bufferedAmount < MAX_PUBLIC_SEND_BACKLOG) return true;
    // 受け手が読み進めない場合は接続を閉じ、送信待ちのデータを解放する。
    ws.terminate();
    return false;
  }

  sendToHosts(message) {
    this.clients.forEach((clientInfo, ws) => {
      if (clientInfo.role === 'host' && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
      }
    });
  }

  /**
   * 全クライアントにブロードキャスト
   * @param {object} message - メッセージ
   * @param {WebSocket} excludeWs - 除外するクライアント（送信元など）
   */
  broadcast(message, excludeWs = null) {
    let payload;
    this.clients.forEach((clientInfo, ws) => {
      if (ws === excludeWs || clientInfo.role === 'poll-viewer' || !this.canSend(ws)) return;
      payload ??= JSON.stringify(message);
      ws.send(payload);
    });
  }

  /**
   * ★ ④: stamp-config ペイロードのビルダ。
   * join時プッシュと変更時ブロードキャストで同一の許可リスト部集合を使い、
   * 配信内容の乖離（一方でだけ機微情報が混ざる等）を構造的に防ぐ。
   * 注意: ここに新しいキーを追加する場合、GET /api/stamp-config 側の
   * ストリップ規則（routes.js）とあわせて機微情報の有無を確認すること。
   */
  buildStampConfigMessage() {
    const config = this.stampConfig.getAll();
    return {
      type: 'stamp-config',
      config: {
        maxFileSize: config.maxFileSize,
        maxStampCount: config.maxStampCount,
        listenerAddPermission: config.listenerAddPermission,
        passwordRequired: !!config.discordPassword,
        categories: this.stampConfig.getCategories(),
        videoVolume: config.videoVolume ?? 50,
        muteVideo: config.muteVideo || false,
        videoStampNormalize: !!config.videoStampNormalize,
        videoStampNormalizeMode: config.videoStampNormalizeMode === 'ffmpeg' ? 'ffmpeg' : 'realtime',
        stampDuration: config.stampDuration || 3,
        stampBaseSize: config.stampBaseSize || 220,
        staticThumbnailPreview: !!config.staticThumbnailPreview,
        thumbnailHoverZoom: !!config.thumbnailHoverZoom,
        videoStampAntiSpam: !!config.videoStampAntiSpam,
        videoStampAntiSpamMode: config.videoStampAntiSpamMode === 'replace' ? 'replace' : 'ignore',
        stampVideoPlayToEnd: !!config.stampVideoPlayToEnd,
        // 一覧の1ページの件数（0 = 分けない）。配信者が決めて全員に効く
        stampListPageSize: config.stampListPageSize ?? 30,
        // リスナーのカテゴリ作成・削除：none / create / both
        listenerCategoryPermission: config.listenerCategoryPermission || 'none'
      }
    };
  }

  /**
   * ★ ④: 設定変更を接続中クライアント全員へ配信する。
   * 従来 stamp-config は join 時しか送られず、接続中の viewer は再接続まで
   * 旧設定（追加権限・オーバーレイ音量等の UI ゲート）を持続した。
   * 型は join 時と同じ 'stamp-config' を再利用するため、旧クライアントも
   * 既存ハンドラ（設定適用+オーバーレイ転送のみ・冪等、アラート類なし）で
   * そのまま処理できる。配信失敗で保存処理を巻き込まないこと。
   */
  broadcastStampConfig(excludeWs = null) {
    if (!this.stampConfig) return;
    try {
      this.broadcast(this.buildStampConfigMessage(), excludeWs);
      console.log(`⚙️ スタンプ設定を配信しました (接続数: ${this.clients.size})`);
    } catch (error) {
      console.error('❌ スタンプ設定配信失敗:', error);
    }
  }

  /**
   * 接続中のクライアント数を取得
   * @returns {number}
   */
  getClientCount() {
    return this.clients.size;
  }

  /**
   * 接続中のホスト数を取得
   * @returns {number}
   */
  getHostCount() {
    let count = 0;
    this.clients.forEach((info) => {
      if (info.role === 'host') count++;
    });
    return count;
  }
  /**
   * クリーンアップ
   */
  close() {
    clearInterval(this.cleanupTimer);
    this.vcastControl.close();
    this.listenerAvatars.close();
    this.drawing.close();
    this.replyLottery.close();
    this.replySlot.close();
    this.replyPet.close();
    this.listenerPoll.shutdown();
    this.topicGacha.shutdown();
    this.breakNotice.shutdown();
    this.expedition.close();
    this.clients.forEach((_, ws) => {
      ws.close();
    });
    this.wss.close();
    this.publicWss.close();
    console.log('✅ WebSocketサーバーを停止しました');
  }

  handleProfileConfigRequest(ws) {
    if (!this.profileConfig) return;
    try {
      this.sendTo(ws, {
        type: 'profile-config-sync',
        config: this.profileConfig.getPublic()
      });
    } catch (error) {
      console.error('❌ プロフィール設定送信失敗:', error);
    }
  }
}

module.exports = WebSocketManager;

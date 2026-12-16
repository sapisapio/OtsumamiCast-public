/**
 * UPnP（IGD）でルーターのポートを開け閉めする最小限のクライアント
 *
 * Node の標準機能だけで書いている（以前の nat-upnp は更新が止まり、
 * 中で使う request / xml2js などに既知の脆弱性があった）。
 *
 * 同じ LAN にルーターのふりをする機器がいても困らないように:
 * - 返事に書かれた機器説明の場所（LOCATION）と操作の宛先（controlURL）は、
 *   返事をよこした機器自身の LAN 内アドレスでなければ従わない
 * - 受け取る XML は大きさを制限し、必要な項目だけを文字列として取り出す
 */

const dgram = require('dgram');
const http = require('http');
const os = require('os');

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1'
];
const SERVICE_TYPES = [
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1'
];
const MAX_XML_BYTES = 256 * 1024;

/** 家庭内ネットワーク（RFC 1918）とリンクローカルの IPv4 アドレスか */
function isLanAddress(address) {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(String(address || ''));
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXml(text) {
  return String(text).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}

/** XML から最初のタグの中身を取り出す（名前空間の接頭辞は無視する） */
function tagText(xml, name) {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml);
  return m ? decodeXml(m[1].trim()) : null;
}

/** 機器説明の XML から、ポートを開け閉めするサービスの宛先を探す */
function findControlUrl(descriptionXml, location) {
  const services = descriptionXml.match(/<(?:[\w-]+:)?service(?:\s[^>]*)?>[\s\S]*?<\/(?:[\w-]+:)?service>/gi) || [];
  const base = tagText(descriptionXml, 'URLBase') || location;
  for (const type of SERVICE_TYPES) {
    for (const block of services) {
      if (tagText(block, 'serviceType') !== type) continue;
      const control = tagText(block, 'controlURL');
      if (!control) continue;
      return { serviceType: type, controlUrl: new URL(control, base).href };
    }
  }
  return null;
}

/** 決まった相手への HTTP。大きさと時間を制限し、転送はたどらない */
function httpRequest(url, { method = 'GET', headers = {}, body = null, timeout }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, timeout }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_XML_BYTES) {
          req.destroy(new Error('ルーターの応答が大きすぎます'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({
        status: res.statusCode,
        text: Buffer.concat(chunks).toString('utf8'),
        // ルーターへつないだときのこの PC 側のアドレス（ポートの転送先になる）
        localAddress: String(req.socket?.localAddress || '').replace(/^::ffff:/, '') || null
      }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('UPnP timed out'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

class UpnpClient {
  /**
   * @param {object} [options]
   * @param {number} [options.timeout] 1回の問い合わせの待ち時間（ミリ秒）
   * @param {{address: string, port: number}} [options.ssdp] 探索の送り先（テスト用）
   * @param {(address: string) => boolean} [options.isAllowedDevice] 従ってよい機器のアドレスか（テスト用）
   * @param {string[]} [options.sourceAddresses] 呼びかけに使うこの PC のアドレス（テスト用）
   */
  constructor({ timeout = 5000, ssdp = { address: SSDP_ADDRESS, port: SSDP_PORT }, isAllowedDevice = isLanAddress, sourceAddresses = null } = {}) {
    this.timeout = timeout;
    this.ssdp = ssdp;
    this.isAllowedDevice = isAllowedDevice;
    this.sourceAddresses = sourceAddresses;
    this.gateway = null; // { controlUrl, serviceType, deviceAddress, localAddress }
  }

  /** ルーターを探して、ポートを開け閉めする宛先を覚える */
  async findGateway() {
    if (this.gateway) return this.gateway;
    const candidates = await this.search();
    let lastError = null;
    for (const { location, address } of candidates) {
      try {
        const description = await httpRequest(location, { timeout: this.timeout });
        if (description.status !== 200) throw new Error(`機器説明を取得できません（HTTP ${description.status}）`);
        const found = findControlUrl(description.text, location);
        if (!found) continue;
        // 操作の宛先も、返事をよこした機器自身でなければ従わない
        if (new URL(found.controlUrl).hostname !== address) {
          throw new Error('ルーターの操作先が別の機器を指しています');
        }
        this.gateway = { ...found, deviceAddress: address, localAddress: description.localAddress };
        return this.gateway;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error('No UPnP gateway (IGD) found');
  }

  /**
   * SSDP でルーターに呼びかけ、返事（機器説明の場所）を集める。
   * Windows では「どの口からでも」で送ると届かないことがあるので、
   * ネットワークの口（IPv4 アドレス）ごとに送り口を作って呼びかける。
   */
  search() {
    return new Promise((resolve, reject) => {
      const found = new Map();
      const sockets = [];
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        for (const socket of sockets) {
          try { socket.close(); } catch { /* 閉じ済み */ }
        }
        if (found.size) resolve([...found.values()]);
        else reject(new Error('No UPnP gateway (IGD) found'));
      };
      const timer = setTimeout(finish, Math.min(this.timeout, 3000));
      const onMessage = (msg, rinfo) => {
        const text = msg.toString('utf8', 0, Math.min(msg.length, 4096));
        const location = /^location:\s*(\S+)/im.exec(text)?.[1];
        if (!location || found.has(location)) return;
        let url;
        try { url = new URL(location); } catch { return; }
        // 機器説明の場所は、返事をよこした機器自身の LAN 内アドレスに限る
        if (url.protocol !== 'http:' || url.hostname !== rinfo.address || !this.isAllowedDevice(rinfo.address)) return;
        found.set(location, { location: url.href, address: rinfo.address });
        // ルーターが見つかったら、少しだけ他の返事を待って終える
        clearTimeout(timer);
        setTimeout(finish, 300);
      };
      const addresses = this.interfaces();
      let failed = 0;
      for (const address of addresses) {
        const socket = dgram.createSocket('udp4');
        sockets.push(socket);
        socket.on('message', onMessage);
        socket.on('error', () => {
          // この口が使えなくても、ほかの口で続ける
          failed += 1;
          if (failed === addresses.length && !done) {
            done = true;
            clearTimeout(timer);
            reject(new Error('No UPnP gateway (IGD) found'));
          }
        });
        socket.bind(0, address, () => {
          for (const st of SEARCH_TARGETS) {
            const message = Buffer.from(
              `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDRESS}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`
            );
            socket.send(message, this.ssdp.port, this.ssdp.address, () => {});
          }
        });
      }
    });
  }

  /** 呼びかけに使う、この PC の IPv4 アドレス（LAN 内のもの） */
  interfaces() {
    if (this.sourceAddresses) return this.sourceAddresses;
    const list = [];
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries || []) {
        if (entry.family === 'IPv4' && !entry.internal && isLanAddress(entry.address)) list.push(entry.address);
      }
    }
    return list.length ? list : ['0.0.0.0'];
  }

  /** ルーターへの操作（SOAP）。失敗したら UPnP のエラー番号つきで投げる */
  async soap(action, args = {}) {
    const gateway = await this.findGateway();
    const params = Object.entries(args).map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`).join('');
    const body = '<?xml version="1.0"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      `<s:Body><u:${action} xmlns:u="${gateway.serviceType}">${params}</u:${action}></s:Body></s:Envelope>`;
    let response;
    try {
      response = await httpRequest(gateway.controlUrl, {
        method: 'POST',
        timeout: this.timeout,
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'Content-Length': Buffer.byteLength(body),
          SOAPAction: `"${gateway.serviceType}#${action}"`
        },
        body
      });
    } catch (error) {
      this.gateway = null; // ルーターが替わった・再起動したときは次回探し直す
      throw error;
    }
    if (response.status !== 200) {
      const code = tagText(response.text, 'errorCode');
      const description = tagText(response.text, 'errorDescription');
      const error = new Error(`UPnP ${action} failed${code ? ` (${code}${description ? ` ${description}` : ''})` : ` (HTTP ${response.status})`}`);
      error.upnpCode = code ? Number(code) : null;
      throw error;
    }
    return response.text;
  }

  async externalIp() {
    const text = await this.soap('GetExternalIPAddress');
    return tagText(text, 'NewExternalIPAddress');
  }

  async portMapping({ public: publicPort, private: privatePort, ttl = 0, description = 'OtsumamiCast', protocol = 'TCP' }) {
    const gateway = await this.findGateway();
    if (!gateway.localAddress) throw new Error('この PC の LAN 内アドレスが分かりません');
    await this.soap('AddPortMapping', {
      NewRemoteHost: '',
      NewExternalPort: publicPort,
      NewProtocol: protocol,
      NewInternalPort: privatePort ?? publicPort,
      NewInternalClient: gateway.localAddress,
      NewEnabled: 1,
      NewPortMappingDescription: description,
      NewLeaseDuration: ttl
    });
  }

  async portUnmapping({ public: publicPort, protocol = 'TCP' }) {
    await this.soap('DeletePortMapping', {
      NewRemoteHost: '',
      NewExternalPort: publicPort,
      NewProtocol: protocol
    });
  }

  close() {
    this.gateway = null;
  }
}

module.exports = { UpnpClient, findControlUrl, isLanAddress, tagText };
